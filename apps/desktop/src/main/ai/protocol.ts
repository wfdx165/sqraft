/**
 * 主进程 AI 协议入口：OpenAI-compatible 流式对话 + 各协议分发 + models.dev 能力目录。
 *
 * - OpenAI-compatible：OpenCode Go / OpenAI / DeepSeek / OpenRouter / 自定义供应商
 * - Anthropic：protocol-anthropic.ts
 * - Gemini：protocol-gemini.ts
 * 出网统一走 main/net/client.ts（遵守 ADR-0050 的代理设置）。
 */
import type { Readable } from "node:stream";
import type { AiAssistantResult, AiModelInfo, AiUsage } from "../../shared/ipc";
import { aiModelKey } from "../../shared/ipc";
import type { HopPolicy, RequestOptions, RequestResult, Transport } from "../net/client";
import { requestBytes, requestStream } from "../net/client";
import { listAnthropicModels, streamAnthropic } from "./protocol-anthropic";
import { listGeminiModels, streamGemini } from "./protocol-gemini";
import {
  agentHeaders,
  AiProtocolError,
  CATALOG_TTL_MS,
  catalogPolicy,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT,
  MAX_OUTPUT_RESERVE,
  MODELS_DEV_URL,
  networkError,
  OPENCODE_GO_BASE_URL,
  openCodePolicy,
  readErrorMessage,
  readLimited,
  runStreamWithRetry,
  sanitizeDetail,
  SQRAFT_AGENT_USER_AGENT,
  SseParser,
  statusError,
  type AiEndpoint,
  type ApiModelSummary,
  type CatalogModel,
  type ChatCallOptions,
  type ListModelsOptions,
  type ProviderCatalog,
} from "./protocol-core";

export {
  AiProtocolError,
  CATALOG_TTL_MS,
  catalogPolicy,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT,
  MAX_OUTPUT_RESERVE,
  MODELS_DEV_URL,
  OPENCODE_GO_BASE_URL,
  openCodePolicy,
  sanitizeDetail,
  SQRAFT_AGENT_USER_AGENT,
  SseParser,
  type AiEndpoint,
  type ApiModelSummary,
  type CatalogModel,
  type ChatCallOptions,
  type ListModelsOptions,
  type ProviderCatalog,
};
export const OPENCODE_GO_MODELS_URL = `${OPENCODE_GO_BASE_URL}/models`;
export const OPENCODE_GO_CHAT_URL = `${OPENCODE_GO_BASE_URL}/chat/completions`;

function trimBase(baseUrl?: string): string {
  return (baseUrl || OPENCODE_GO_BASE_URL).replace(/\/+$/, "");
}

function sameOriginPolicy(baseUrl: string): HopPolicy {
  let origin: string | null = null;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    origin = null;
  }
  return (url) => url.protocol === "https:" && url.origin === origin;
}

function openAiPolicy(options: { baseUrl?: string; policy?: HopPolicy }): HopPolicy {
  if (options.policy) return options.policy;
  const base = trimBase(options.baseUrl);
  if (base === OPENCODE_GO_BASE_URL) return openCodePolicy;
  return sameOriginPolicy(base);
}

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface ChunkPayload {
  content?: string;
  reasoning?: string;
  finishReason?: string | null;
  usage?: AiUsage;
  toolCalls?: Array<{ index: number; id?: string; name?: string; arguments?: string }>;
  error?: string;
}

/** 解析一条流式 chunk；不认识的字段静默忽略。 */
export function parseStreamChunk(raw: string): ChunkPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const errorObj = obj.error;
  if (errorObj && typeof errorObj === "object") {
    const msg = (errorObj as { message?: unknown }).message;
    return { error: typeof msg === "string" && msg ? msg : "stream error" };
  }
  const out: ChunkPayload = {};
  const usage = obj.usage;
  if (usage && typeof usage === "object") {
    const u = usage as Record<string, unknown>;
    out.usage = {
      promptTokens: typeof u.prompt_tokens === "number" ? u.prompt_tokens : null,
      completionTokens: typeof u.completion_tokens === "number" ? u.completion_tokens : null,
    };
  }
  const choices = obj.choices;
  if (!Array.isArray(choices) || choices.length === 0) return out;
  const choice = choices[0] as Record<string, unknown>;
  if (typeof choice.finish_reason === "string") out.finishReason = choice.finish_reason;
  const delta = choice.delta;
  if (!delta || typeof delta !== "object") return out;
  const d = delta as Record<string, unknown>;
  if (typeof d.content === "string" && d.content) out.content = d.content;
  const reasoning = typeof d.reasoning_content === "string" ? d.reasoning_content : d.reasoning;
  if (typeof reasoning === "string" && reasoning) out.reasoning = reasoning;
  const calls = d.tool_calls;
  if (Array.isArray(calls)) {
    const mapped: NonNullable<ChunkPayload["toolCalls"]> = [];
    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i] as Record<string, unknown>;
      if (!call || typeof call !== "object") continue;
      const index = typeof call.index === "number" ? call.index : i;
      const fn = call.function as Record<string, unknown> | undefined;
      mapped.push({
        index,
        id: typeof call.id === "string" && call.id ? call.id : undefined,
        name: typeof fn?.name === "string" && fn.name ? fn.name : undefined,
        arguments: typeof fn?.arguments === "string" ? fn.arguments : undefined,
      });
    }
    if (mapped.length > 0) out.toolCalls = mapped;
  }
  return out;
}

function collectChunk(
  chunk: ChunkPayload,
  state: {
    content: string;
    reasoning: string;
    toolCalls: Map<number, PartialToolCall>;
    finishReason: string | null;
    usage: AiUsage | null;
  },
): { text?: string; reasoning?: string } {
  if (chunk.error) throw new AiProtocolError("badResponse", null, sanitizeDetail(chunk.error), false);
  if (chunk.usage) state.usage = chunk.usage;
  if (chunk.finishReason) state.finishReason = chunk.finishReason;
  if (chunk.toolCalls) {
    for (const part of chunk.toolCalls) {
      const current = state.toolCalls.get(part.index) ?? { id: "", name: "", arguments: "" };
      if (part.id) current.id = part.id;
      if (part.name) current.name += part.name;
      if (part.arguments) current.arguments += part.arguments;
      state.toolCalls.set(part.index, current);
    }
  }
  let text: string | undefined;
  if (chunk.content) {
    state.content += chunk.content;
    text = chunk.content;
  }
  let reasoning: string | undefined;
  if (chunk.reasoning) {
    state.reasoning += chunk.reasoning;
    reasoning = chunk.reasoning;
  }
  return { text, reasoning };
}

async function chatOpenAiOnce(
  options: ChatCallOptions,
  onDelta?: ChatCallOptions["onDelta"],
): Promise<AiAssistantResult> {
  const base = trimBase(options.baseUrl);
  const url = `${base}/chat/completions`;
  const custom = options.providerId?.startsWith("custom_") === true;
  const body = JSON.stringify({
    model: options.model,
    messages: options.messages,
    tools: options.tools.length > 0 ? options.tools : undefined,
    tool_choice: options.tools.length > 0 ? "auto" : undefined,
    stream: true,
    ...(custom ? {} : { stream_options: { include_usage: true } }),
  });
  const requestOptions: RequestOptions = {
    method: "POST",
    headers: {
      ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...agentHeaders(options.userAgent, options.providerId, options.sessionId),
    },
    body,
    signal: options.signal,
    policy: openAiPolicy(options),
    timeoutMs: 30_000,
  };
  let response: RequestResult;
  try {
    response = await requestStream(url, requestOptions, options.transport);
  } catch (error) {
    throw networkError(error, options.signal, options.apiKey);
  }
  if (response.status < 200 || response.status >= 300) {
    const text = await readLimited(response, 4096);
    throw statusError(response.status, readErrorMessage(text, options.apiKey));
  }

  const state = {
    content: "",
    reasoning: "",
    toolCalls: new Map<number, PartialToolCall>(),
    finishReason: null as string | null,
    usage: null as AiUsage | null,
  };
  const parser = new SseParser();
  const decoder = new TextDecoder();
  let done = false;
  let emitted = false;

  const consume = (payload: string): void => {
    if (done) return;
    if (payload.trim() === "[DONE]") {
      done = true;
      return;
    }
    const chunk = parseStreamChunk(payload);
    if (!chunk) return;
    const { text, reasoning } = collectChunk(chunk, state);
    if (text) {
      emitted = true;
      onDelta?.({ kind: "text", text });
    }
    if (reasoning) {
      emitted = true;
      onDelta?.({ kind: "reasoning", text: reasoning });
    }
  };

  try {
    for await (const raw of response.stream as Readable) {
      if (options.signal?.aborted) throw new AiProtocolError("cancelled");
      const text = decoder.decode(raw as Buffer, { stream: true });
      for (const event of parser.push(text)) consume(event);
      if (done) break;
    }
    for (const event of parser.push(decoder.decode())) consume(event);
    if (!done) {
      for (const event of parser.flush()) consume(event);
    }
  } catch (error) {
    if (error instanceof AiProtocolError) {
      if (emitted) throw new AiProtocolError(error.code, error.status, error.detail, false);
      throw error;
    }
    const mapped = networkError(error, options.signal, options.apiKey);
    throw new AiProtocolError(mapped.code, mapped.status, mapped.detail, emitted ? false : mapped.retryable);
  }

  if (!done && emitted === false && state.content === "" && state.reasoning === "" && state.toolCalls.size === 0) {
    throw new AiProtocolError("badResponse", null, "empty stream", true);
  }

  const toolCalls = [...state.toolCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, call], position) => ({
      id: call.id || `call_${index}_${position}`,
      type: "function" as const,
      function: { name: call.name, arguments: call.arguments || "{}" },
    }));

  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls,
    finishReason: state.finishReason,
    usage: state.usage,
  };
}

export async function streamChat(options: ChatCallOptions): Promise<AiAssistantResult> {
  const protocol = options.protocol ?? "openai";
  if (protocol === "anthropic") return streamAnthropic(options);
  if (protocol === "gemini") return streamGemini(options);
  return runStreamWithRetry(options, (onDelta) => chatOpenAiOnce(options, onDelta));
}

async function listOpenAiModels(
  endpoint: AiEndpoint,
  options: ListModelsOptions = {},
): Promise<ApiModelSummary[]> {
  const base = trimBase(endpoint.baseUrl);
  const url = `${base}/models`;
  let response: Awaited<ReturnType<typeof requestBytes>>;
  try {
    response = await requestBytes(
      url,
      {
        headers: {
          ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
          Accept: "application/json",
          ...agentHeaders(options.userAgent, endpoint.providerId),
        },
        signal: options.signal,
        policy: openAiPolicy(endpoint),
        timeoutMs: 10_000,
        maxBytes: 2_000_000,
      },
      options.transport,
    );
  } catch (error) {
    const mapped = networkError(error, options.signal, endpoint.apiKey);
    throw new AiProtocolError(mapped.code, mapped.status, mapped.detail, false);
  }
  const text = new TextDecoder().decode(response.bytes);
  if (response.status < 200 || response.status >= 300) {
    throw statusError(response.status, readErrorMessage(text, endpoint.apiKey));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AiProtocolError("badResponse", response.status, "invalid models response", false);
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
      ? (parsed as { data: unknown[] }).data
      : [];
  const seen = new Set<string>();
  const out: ApiModelSummary[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : id;
    out.push({ id, name });
  }
  return out;
}

/** 兼容旧调用 `listModels("sk-…")`；新代码传 AiEndpoint（protocol/baseUrl/policy/Key）。 */
export async function listModels(
  target: string | AiEndpoint,
  options: ListModelsOptions = {},
): Promise<ApiModelSummary[]> {
  const endpoint: AiEndpoint =
    typeof target === "string"
      ? { apiKey: target, protocol: "openai", baseUrl: OPENCODE_GO_BASE_URL, policy: openCodePolicy }
      : {
          ...target,
          protocol: target.protocol ?? "openai",
          baseUrl: target.baseUrl ?? OPENCODE_GO_BASE_URL,
        };
  if (endpoint.protocol === "anthropic") return listAnthropicModels(endpoint, options);
  if (endpoint.protocol === "gemini") return listGeminiModels(endpoint, options);
  return listOpenAiModels(endpoint, options);
}

export type OpenCodeCatalog = ProviderCatalog;

/** 从 models.dev 全量目录中提取指定供应商的能力字段，别把 7MB 全存进缓存。 */
export function extractProviderCatalog(raw: unknown, providerKey: string): ProviderCatalog {
  const out: ProviderCatalog = {};
  if (!raw || typeof raw !== "object") return out;
  const provider = (raw as Record<string, unknown>)[providerKey];
  if (!provider || typeof provider !== "object") return out;
  const models = (provider as { models?: unknown }).models;
  if (!models || typeof models !== "object") return out;
  for (const [id, value] of Object.entries(models as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const m = value as Record<string, unknown>;
    const modalities = m.modalities && typeof m.modalities === "object" ? (m.modalities as { input?: unknown }).input : null;
    const inputs = Array.isArray(modalities) ? modalities.filter((x): x is string => typeof x === "string") : [];
    const limit = m.limit && typeof m.limit === "object" ? (m.limit as Record<string, unknown>) : {};
    const contextWindow =
      typeof limit.context === "number" && Number.isFinite(limit.context) && limit.context > 0
        ? Math.round(limit.context)
        : DEFAULT_CONTEXT_WINDOW;
    const maxOutput =
      typeof limit.output === "number" && Number.isFinite(limit.output) && limit.output > 0
        ? Math.round(limit.output)
        : DEFAULT_MAX_OUTPUT;
    out[id] = {
      vision: inputs.includes("image"),
      toolCall: typeof m.tool_call === "boolean" ? m.tool_call : null,
      contextWindow,
      maxOutput,
    };
  }
  return out;
}

export function extractOpenCodeGoCatalog(raw: unknown): OpenCodeCatalog {
  return extractProviderCatalog(raw, "opencode-go");
}

/** 一次拉取 models.dev，按 providerId → models.dev key 映射提取各家能力目录。 */
export async function fetchModelsDevCatalogs(
  providerKeys: Record<string, string>,
  options: { signal?: AbortSignal; transport?: Transport; userAgent?: string } = {},
): Promise<Record<string, ProviderCatalog>> {
  let response: Awaited<ReturnType<typeof requestBytes>>;
  try {
    response = await requestBytes(
      MODELS_DEV_URL,
      {
        headers: {
          Accept: "application/json",
          ...agentHeaders(options.userAgent),
        },
        signal: options.signal,
        policy: catalogPolicy,
        timeoutMs: 15_000,
        maxBytes: 16_000_000,
      },
      options.transport,
    );
  } catch (error) {
    const mapped = networkError(error, options.signal);
    throw new AiProtocolError(mapped.code, mapped.status, mapped.detail, false);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new AiProtocolError("server", response.status, "models.dev unavailable", false);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(response.bytes));
  } catch {
    throw new AiProtocolError("badResponse", response.status, "invalid models.dev catalog", false);
  }
  const out: Record<string, ProviderCatalog> = {};
  for (const [providerId, key] of Object.entries(providerKeys)) {
    out[providerId] = extractProviderCatalog(parsed, key);
  }
  return out;
}

export async function fetchOpenCodeCatalog(
  options: { signal?: AbortSignal; transport?: Transport; userAgent?: string } = {},
): Promise<OpenCodeCatalog> {
  const catalogs = await fetchModelsDevCatalogs({ "opencode-go": "opencode-go" }, options);
  return catalogs["opencode-go"] ?? {};
}

/** `/models` 列表与 models.dev 能力合并；未知视觉一律按文本处理。 */
export function mergeModels(
  apiModels: readonly ApiModelSummary[],
  catalog: ProviderCatalog,
  provider: { id: string; name: string } = { id: "opencode-go", name: "OpenCode Go" },
): AiModelInfo[] {
  return apiModels
    .map((model) => {
      const meta = catalog[model.id];
      return {
        key: aiModelKey(provider.id, model.id),
        providerId: provider.id,
        providerName: provider.name,
        id: model.id,
        name: model.name || model.id,
        vision: meta?.vision === true,
        toolCall: meta ? meta.toolCall : null,
        contextWindow: meta?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
        maxOutput: meta?.maxOutput ?? DEFAULT_MAX_OUTPUT,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** 消息里的图片/文本 part 统一规范成 OpenAI-compatible 形状（留给测试断言用）。 */
export function normalizeContent(content: import("../../shared/ipc").AiContent | null | undefined): import("../../shared/ipc").AiContent | null {
  if (content == null) return null;
  if (typeof content === "string") return content;
  return content.map((part) => (part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: part.image_url.url } }));
}
