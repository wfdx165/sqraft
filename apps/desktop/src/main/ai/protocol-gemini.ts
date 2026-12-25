/**
 * Google Gemini generateContent 协议适配（SSE 流式文本、thought、functionCall、inlineData 图片、/models）。
 */
import type { Readable } from "node:stream";
import type {
  AiAssistantResult,
  AiChatMessage,
  AiContent,
  AiToolCall,
  AiToolDefinition,
} from "../../shared/ipc";
import type { AiEndpoint, ApiModelSummary, ChatCallOptions, ListModelsOptions } from "./protocol-core";
import {
  AiProtocolError,
  DEFAULT_MAX_OUTPUT,
  agentHeaders,
  dedupeModels,
  networkError,
  parseModelListJson,
  readErrorMessage,
  readLimited,
  runStreamWithRetry,
  sanitizeDetail,
  SseParser,
  statusError,
  usageOf,
} from "./protocol-core";
import { requestBytes, requestStream, type RequestResult } from "../net/client";

const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta";

function trimBase(baseUrl?: string): string {
  return (baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
}

function geminiDefaultPolicy(url: URL): boolean {
  return url.protocol === "https:" && url.origin === "https://generativelanguage.googleapis.com";
}

function imageData(url: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(url);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function geminiParts(content: AiContent | null | undefined): Record<string, unknown>[] {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ text: content }] : [];
  const parts: Record<string, unknown>[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text) parts.push({ text: part.text });
    } else {
      const image = imageData(part.image_url.url);
      if (image) parts.push({ inlineData: image });
      else parts.push({ text: "[Image omitted: unsupported image URL]" });
    }
  }
  return parts;
}

function textOf(content: AiContent | null | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* invalid JSON */
  }
  return null;
}

/** 内部 OpenAI-compatible 历史 → Gemini contents + systemInstruction。 */
export function toGeminiContents(messages: AiChatMessage[]): {
  system: string;
  contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];
  const toolNames = new Map<string, string>();
  const push = (role: "user" | "model", parts: Record<string, unknown>[]): void => {
    if (parts.length === 0) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const message of messages) {
    if (message.role === "system") {
      const text = textOf(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "user") {
      push("user", geminiParts(message.content));
      continue;
    }
    if (message.role === "assistant") {
      const parts = geminiParts(message.content);
      for (const call of message.tool_calls ?? []) {
        toolNames.set(call.id, call.function.name);
        parts.push({
          functionCall: {
            name: call.function.name,
            args: parseObject(call.function.arguments) ?? {},
          },
        });
      }
      push("model", parts);
      continue;
    }
    if (message.role === "tool") {
      const text = typeof message.content === "string" ? message.content : textOf(message.content);
      const parsed = parseObject(text);
      const response = parsed ?? { result: text || "(empty)" };
      const name = toolNames.get(message.tool_call_id ?? "") ?? "tool";
      push("user", [{ functionResponse: { name, response } }]);
    }
  }
  return { system: systemParts.join("\n\n"), contents };
}

const GEMINI_SCHEMA_KEYS = new Set([
  "type",
  "description",
  "properties",
  "required",
  "items",
  "enum",
  "nullable",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "format",
  "anyOf",
  "oneOf",
]);

/** Gemini 的 OpenAPI Schema 不认识 JSON Schema 的部分关键字，递归裁掉。 */
export function sanitizeGeminiSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeGeminiSchema(item));
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  if (obj.properties && typeof obj.properties === "object") {
    const properties: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(obj.properties as Record<string, unknown>)) {
      properties[key] = sanitizeGeminiSchema(schema);
    }
    const out: Record<string, unknown> = { ...obj, properties };
    for (const key of Object.keys(out)) {
      if (!GEMINI_SCHEMA_KEYS.has(key)) delete out[key];
    }
    if (!out.type) out.type = "object";
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(obj)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    out[key] = key === "items" || key === "anyOf" || key === "oneOf" ? sanitizeGeminiSchema(child) : child;
  }
  return out;
}

function geminiTools(tools: AiToolDefinition[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    parameters: sanitizeGeminiSchema(
      tool.function.parameters && typeof tool.function.parameters === "object"
        ? { type: "object", ...tool.function.parameters }
        : { type: "object", properties: {} },
    ),
  }));
}

function stopReasonToOpenAi(reason: unknown): string | null {
  if (typeof reason !== "string" || !reason) return null;
  if (reason === "STOP") return "stop";
  if (reason === "MAX_TOKENS") return "length";
  return reason.toLowerCase();
}

function streamErrorFromPayload(error: unknown): AiProtocolError {
  if (!error || typeof error !== "object") return new AiProtocolError("badResponse", null, "Gemini stream error", false);
  const record = error as Record<string, unknown>;
  const code = typeof record.code === "number" ? record.code : null;
  const detail = sanitizeDetail(record.message ?? error);
  if (code !== null) {
    const mapped = statusError(code, detail);
    return new AiProtocolError(mapped.code, mapped.status, mapped.detail, mapped.retryable);
  }
  return new AiProtocolError("badResponse", null, detail, false);
}

interface GeminiStreamState {
  content: string;
  reasoning: string;
  finishReason: string | null;
  usage: ReturnType<typeof usageOf>;
  toolCalls: AiToolCall[];
  toolIndex: number;
  done: boolean;
}

function createGeminiState(): GeminiStreamState {
  return {
    content: "",
    reasoning: "",
    finishReason: null,
    usage: null,
    toolCalls: [],
    toolIndex: 0,
    done: false,
  };
}

/** 处理一条 Gemini SSE payload，更新累计状态并返回本次文本/思考增量。 */
export function applyGeminiEvent(
  payload: string,
  state: GeminiStreamState,
): { text?: string; reasoning?: string } | null {
  if (state.done) return null;
  if (payload.trim() === "[DONE]") {
    state.done = true;
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.error) throw streamErrorFromPayload(obj.error);
  const feedback =
    obj.promptFeedback && typeof obj.promptFeedback === "object"
      ? (obj.promptFeedback as Record<string, unknown>)
      : null;
  if (feedback && typeof feedback.blockReason === "string") {
    throw new AiProtocolError("badResponse", null, sanitizeDetail(`blocked: ${feedback.blockReason}`), false);
  }
  let text: string | undefined;
  let reasoning: string | undefined;
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  const candidate =
    candidates[0] && typeof candidates[0] === "object" ? (candidates[0] as Record<string, unknown>) : null;
  if (candidate) {
    const contentObj =
      candidate.content && typeof candidate.content === "object"
        ? (candidate.content as Record<string, unknown>)
        : null;
    const parts = contentObj && Array.isArray(contentObj.parts) ? contentObj.parts : [];
    for (const rawPart of parts) {
      if (!rawPart || typeof rawPart !== "object") continue;
      const part = rawPart as Record<string, unknown>;
      if (typeof part.text === "string") {
        if (part.thought === true) {
          state.reasoning += part.text;
          reasoning = (reasoning ?? "") + part.text;
        } else {
          state.content += part.text;
          text = (text ?? "") + part.text;
        }
      }
      if (part.functionCall && typeof part.functionCall === "object") {
        const call = part.functionCall as Record<string, unknown>;
        const name = typeof call.name === "string" ? call.name : "";
        if (name) {
          const args = call.args && typeof call.args === "object" ? call.args : {};
          state.toolCalls.push({
            id: `call_${state.toolIndex}`,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          });
          state.toolIndex += 1;
        }
      }
    }
    const nextReason = stopReasonToOpenAi(candidate.finishReason);
    if (nextReason) state.finishReason = nextReason;
  }
  const usageMetadata =
    obj.usageMetadata && typeof obj.usageMetadata === "object"
      ? (obj.usageMetadata as Record<string, unknown>)
      : null;
  if (usageMetadata) {
    const prompt = typeof usageMetadata.promptTokenCount === "number" ? usageMetadata.promptTokenCount : null;
    const candidatesTokens =
      typeof usageMetadata.candidatesTokenCount === "number" ? usageMetadata.candidatesTokenCount : null;
    const thoughts = typeof usageMetadata.thoughtsTokenCount === "number" ? usageMetadata.thoughtsTokenCount : null;
    const completion =
      candidatesTokens !== null || thoughts !== null ? (candidatesTokens ?? 0) + (thoughts ?? 0) : null;
    state.usage = usageOf(prompt, completion);
  }
  if (!text && !reasoning) return null;
  return { ...(text ? { text } : {}), ...(reasoning ? { reasoning } : {}) };
}

function buildGeminiRequest(options: ChatCallOptions): { url: string; body: string; headers: Record<string, string> } {
  const base = trimBase(options.baseUrl);
  const modelId = options.model.replace(/^models\//, "");
  const url = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
  const { system, contents } = toGeminiContents(options.messages);
  const body = JSON.stringify({
    contents,
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { maxOutputTokens: Math.max(256, Math.round(options.maxOutput ?? DEFAULT_MAX_OUTPUT)) },
    ...(options.tools.length > 0
      ? {
          tools: [{ functionDeclarations: geminiTools(options.tools) }],
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        }
      : {}),
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...(options.apiKey ? { "x-goog-api-key": options.apiKey } : {}),
    ...agentHeaders(options.userAgent, options.providerId, options.sessionId),
  };
  return { url, body, headers };
}

function buildGeminiResult(state: GeminiStreamState, emitted: boolean): AiAssistantResult {
  if (state.finishReason === "stop" && state.toolCalls.length > 0) state.finishReason = "tool_calls";
  if (!state.done && !emitted && state.content === "" && state.reasoning === "" && state.toolCalls.length === 0) {
    throw new AiProtocolError("badResponse", null, "empty stream", true);
  }
  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls: state.toolCalls,
    finishReason: state.finishReason,
    usage: state.usage,
  };
}

async function chatGeminiOnce(options: ChatCallOptions, onDelta?: ChatCallOptions["onDelta"]): Promise<AiAssistantResult> {
  const request = buildGeminiRequest(options);
  let response: RequestResult;
  try {
    response = await requestStream(
      request.url,
      {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: options.signal,
        policy: options.policy ?? geminiDefaultPolicy,
        timeoutMs: 60_000,
      },
      options.transport,
    );
  } catch (error) {
    throw networkError(error, options.signal, options.apiKey);
  }
  if (response.status < 200 || response.status >= 300) {
    const text = await readLimited(response, 4096);
    throw statusError(response.status, readErrorMessage(text, options.apiKey));
  }

  const state = createGeminiState();
  const parser = new SseParser();
  const decoder = new TextDecoder();
  let emitted = false;
  const consume = (payload: string): void => {
    const delta = applyGeminiEvent(payload, state);
    if (delta?.text) {
      emitted = true;
      onDelta?.({ kind: "text", text: delta.text });
    }
    if (delta?.reasoning) {
      emitted = true;
      onDelta?.({ kind: "reasoning", text: delta.reasoning });
    }
  };
  try {
    for await (const raw of response.stream as Readable) {
      if (options.signal?.aborted) throw new AiProtocolError("cancelled");
      for (const event of parser.push(decoder.decode(raw as Buffer, { stream: true }))) consume(event);
      if (state.done) break;
    }
    for (const event of parser.push(decoder.decode())) consume(event);
    if (!state.done) {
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
  return buildGeminiResult(state, emitted);
}

export async function streamGemini(options: ChatCallOptions): Promise<AiAssistantResult> {
  return runStreamWithRetry(options, (onDelta) => chatGeminiOnce(options, onDelta));
}

export async function listGeminiModels(
  endpoint: AiEndpoint,
  options: ListModelsOptions = {},
): Promise<ApiModelSummary[]> {
  const base = trimBase(endpoint.baseUrl);
  const url = `${base}/models?pageSize=1000`;
  let response: Awaited<ReturnType<typeof requestBytes>>;
  try {
    response = await requestBytes(
      url,
      {
        headers: {
          Accept: "application/json",
          ...(endpoint.apiKey ? { "x-goog-api-key": endpoint.apiKey } : {}),
          ...agentHeaders(options.userAgent, endpoint.providerId),
        },
        signal: options.signal,
        policy: endpoint.policy ?? geminiDefaultPolicy,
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
  const parsed = parseModelListJson(text, response.status) as Record<string, unknown> | unknown[];
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
      ? (parsed as { models: unknown[] }).models
      : [];
  const filtered = rawList.filter((item): item is Record<string, unknown> => {
    if (!item || typeof item !== "object") return false;
    const methods = (item as Record<string, unknown>).supportedGenerationMethods;
    if (!Array.isArray(methods)) return true;
    return methods.includes("generateContent");
  });
  return dedupeModels(
    filtered.map((item) => {
      const rawName = typeof item.name === "string" ? item.name : "";
      const id = rawName.replace(/^models\//, "");
      return { id, name: item.displayName ?? id };
    }),
  );
}
