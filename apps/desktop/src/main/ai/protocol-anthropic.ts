/**
 * Anthropic Messages 协议适配（流式文本、思考块、工具调用、图片输入、/models）。
 * 只依赖公共协议层与 main/net/client.ts，不引第三方 SDK。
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

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_BASE = "https://api.anthropic.com/v1";

function trimBase(baseUrl?: string): string {
  return (baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
}

function anthropicDefaultPolicy(url: URL): boolean {
  return url.protocol === "https:" && url.origin === "https://api.anthropic.com";
}

function imageBlock(url: string): Record<string, unknown> {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(url);
  if (match) {
    return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
  }
  return { type: "text", text: "[Image omitted: unsupported image URL]" };
}

function contentBlocks(content: AiContent | null | undefined): Record<string, unknown>[] {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content.map((part) =>
    part.type === "text" ? { type: "text", text: part.text } : imageBlock(part.image_url.url),
  );
}

function textOf(content: AiContent | null | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* invalid JSON input */
  }
  return {};
}

/** 内部 OpenAI-compatible 历史 → Anthropic messages + system。 */
export function toAnthropicMessages(messages: AiChatMessage[]): {
  system: string;
  messages: Array<{ role: "user" | "assistant"; content: Record<string, unknown>[] }>;
} {
  const systemParts: string[] = [];
  const out: Array<{ role: "user" | "assistant"; content: Record<string, unknown>[] }> = [];
  const push = (role: "user" | "assistant", blocks: Record<string, unknown>[]): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    if (message.role === "system") {
      const text = textOf(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "user") {
      push("user", contentBlocks(message.content));
      continue;
    }
    if (message.role === "assistant") {
      const blocks: Record<string, unknown>[] = [...contentBlocks(message.content)];
      for (const call of message.tool_calls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input: parseArgs(call.function.arguments),
        });
      }
      push("assistant", blocks);
      continue;
    }
    if (message.role === "tool") {
      const text = typeof message.content === "string" ? message.content : textOf(message.content);
      push("user", [
        {
          type: "tool_result",
          tool_use_id: message.tool_call_id ?? "",
          content: text || "(empty)",
        },
      ]);
    }
  }
  return { system: systemParts.join("\n\n"), messages: out };
}

function anthropicTools(tools: AiToolDefinition[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema:
      tool.function.parameters && typeof tool.function.parameters === "object"
        ? tool.function.parameters
        : { type: "object", properties: {} },
  }));
}

function stopReasonToOpenAi(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  if (reason === "end_turn" || reason === "stop_sequence") return "stop";
  if (reason === "tool_use") return "tool_calls";
  if (reason === "max_tokens") return "length";
  return reason;
}

function streamError(error: unknown): AiProtocolError {
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const type = typeof record.type === "string" ? record.type : "";
  const detail = sanitizeDetail(record.message ?? type ?? "Anthropic stream error");
  if (type === "rate_limit_error") return new AiProtocolError("rateLimit", 429, detail, true);
  if (type === "overloaded_error" || type === "api_error") return new AiProtocolError("server", null, detail, true);
  if (type === "authentication_error" || type === "permission_error") return new AiProtocolError("auth", 401, detail, false);
  if (type === "invalid_request_error") return new AiProtocolError("badRequest", 400, detail, false);
  return new AiProtocolError("badResponse", null, detail, false);
}

interface AnthropicStreamState {
  content: string;
  reasoning: string;
  finishReason: string | null;
  usage: ReturnType<typeof usageOf>;
  toolBlocks: Map<number, { id: string; name: string; args: string }>;
  done: boolean;
}

function createAnthropicState(): AnthropicStreamState {
  return {
    content: "",
    reasoning: "",
    finishReason: null,
    usage: null,
    toolBlocks: new Map(),
    done: false,
  };
}

/** 处理一条 Anthropic SSE payload，更新累计状态并返回本次文本/思考增量。 */
export function applyAnthropicEvent(
  payload: string,
  state: AnthropicStreamState,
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
  const type = typeof obj.type === "string" ? obj.type : "";
  if (type === "message_start") {
    const message = obj.message && typeof obj.message === "object" ? (obj.message as Record<string, unknown>) : {};
    const messageUsage =
      message.usage && typeof message.usage === "object" ? (message.usage as Record<string, unknown>) : {};
    state.usage = usageOf(messageUsage.input_tokens, messageUsage.output_tokens);
    return null;
  }
  if (type === "content_block_start") {
    const index = typeof obj.index === "number" ? obj.index : 0;
    const block =
      obj.content_block && typeof obj.content_block === "object"
        ? (obj.content_block as Record<string, unknown>)
        : {};
    if (block.type === "tool_use") {
      state.toolBlocks.set(index, {
        id: typeof block.id === "string" ? block.id : "",
        name: typeof block.name === "string" ? block.name : "",
        args: "",
      });
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      state.reasoning += block.thinking;
      return { reasoning: block.thinking };
    } else if (block.type === "text" && typeof block.text === "string") {
      state.content += block.text;
      return { text: block.text };
    }
    return null;
  }
  if (type === "content_block_delta") {
    const index = typeof obj.index === "number" ? obj.index : 0;
    const delta = obj.delta && typeof obj.delta === "object" ? (obj.delta as Record<string, unknown>) : {};
    const deltaType = typeof delta.type === "string" ? delta.type : "";
    if (deltaType === "text_delta" && typeof delta.text === "string") {
      state.content += delta.text;
      return { text: delta.text };
    }
    if (deltaType === "thinking_delta" && typeof delta.thinking === "string") {
      state.reasoning += delta.thinking;
      return { reasoning: delta.thinking };
    }
    if (deltaType === "input_json_delta" && typeof delta.partial_json === "string") {
      const current = state.toolBlocks.get(index);
      if (current) current.args += delta.partial_json;
    }
    return null;
  }
  if (type === "message_delta") {
    const delta = obj.delta && typeof obj.delta === "object" ? (obj.delta as Record<string, unknown>) : {};
    const nextReason = stopReasonToOpenAi(delta.stop_reason);
    if (nextReason) state.finishReason = nextReason;
    const messageUsage =
      obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : {};
    if (typeof messageUsage.input_tokens === "number" || typeof messageUsage.output_tokens === "number") {
      state.usage = usageOf(
        state.usage?.promptTokens ?? messageUsage.input_tokens,
        messageUsage.output_tokens ?? state.usage?.completionTokens,
      );
    } else if (typeof messageUsage.output_tokens === "number") {
      state.usage = usageOf(state.usage?.promptTokens ?? null, messageUsage.output_tokens);
    }
    return null;
  }
  if (type === "message_stop") {
    state.done = true;
    return null;
  }
  if (type === "error") throw streamError(obj.error);
  return null;
}

function buildAnthropicRequest(options: ChatCallOptions): { url: string; body: string; headers: Record<string, string> } {
  const base = trimBase(options.baseUrl);
  const { system, messages } = toAnthropicMessages(options.messages);
  const body = JSON.stringify({
    model: options.model,
    max_tokens: Math.max(256, Math.round(options.maxOutput ?? DEFAULT_MAX_OUTPUT)),
    stream: true,
    ...(system ? { system } : {}),
    messages,
    ...(options.tools.length > 0 ? { tools: anthropicTools(options.tools) } : {}),
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "anthropic-version": ANTHROPIC_VERSION,
    ...(options.apiKey ? { "x-api-key": options.apiKey } : {}),
    ...agentHeaders(options.userAgent, options.providerId, options.sessionId),
  };
  return { url: `${base}/messages`, body, headers };
}

function buildAnthropicResult(state: AnthropicStreamState): AiAssistantResult {
  const toolCalls: AiToolCall[] = [...state.toolBlocks.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, call]) => ({
      id: call.id || `toolu_${index}`,
      type: "function" as const,
      function: { name: call.name, arguments: call.args || "{}" },
    }));
  if (!state.done && state.content === "" && state.reasoning === "" && toolCalls.length === 0) {
    throw new AiProtocolError("badResponse", null, "empty stream", true);
  }
  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls,
    finishReason: state.finishReason,
    usage: state.usage,
  };
}

async function chatAnthropicOnce(options: ChatCallOptions, onDelta?: ChatCallOptions["onDelta"]): Promise<AiAssistantResult> {
  const request = buildAnthropicRequest(options);
  let response: RequestResult;
  try {
    response = await requestStream(
      request.url,
      {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: options.signal,
        policy: options.policy ?? anthropicDefaultPolicy,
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

  const state = createAnthropicState();
  const parser = new SseParser();
  const decoder = new TextDecoder();
  let emitted = false;
  const consume = (payload: string): void => {
    const delta = applyAnthropicEvent(payload, state);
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
  return buildAnthropicResult(state);
}

export async function streamAnthropic(options: ChatCallOptions): Promise<AiAssistantResult> {
  return runStreamWithRetry(options, (onDelta) => chatAnthropicOnce(options, onDelta));
}

export async function listAnthropicModels(
  endpoint: AiEndpoint,
  options: ListModelsOptions = {},
): Promise<ApiModelSummary[]> {
  const base = trimBase(endpoint.baseUrl);
  const url = `${base}/models?limit=1000`;
  let response: Awaited<ReturnType<typeof requestBytes>>;
  try {
    response = await requestBytes(
      url,
      {
        headers: {
          Accept: "application/json",
          "anthropic-version": ANTHROPIC_VERSION,
          ...(endpoint.apiKey ? { "x-api-key": endpoint.apiKey } : {}),
          ...agentHeaders(options.userAgent, endpoint.providerId),
        },
        signal: options.signal,
        policy: endpoint.policy ?? anthropicDefaultPolicy,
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
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
      ? (parsed as { data: unknown[] }).data
      : [];
  return dedupeModels(
    rawList
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({ id: item.id, name: item.display_name ?? item.name })),
  );
}
