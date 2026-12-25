/**
 * 主进程 AI 协议公共层：错误归类、SSE、重试与各协议共用的类型。
 * 出网必须走 main/net/client.ts（遵守 ADR-0050 的代理设置）。
 */
import type {
  AiAssistantResult,
  AiChatMessage,
  AiErrorCode,
  AiProviderProtocol,
  AiToolDefinition,
  AiUsage,
} from "../../shared/ipc";
import type { HopPolicy, Transport } from "../net/client";

export const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const DEFAULT_CONTEXT_WINDOW = 131_072;
export const DEFAULT_MAX_OUTPUT = 8_192;
export const MAX_OUTPUT_RESERVE = 16_384;
export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
/** 调用 OpenCode Go 时自报身份，不能用通用 SDK/HTTP 库名称（文档「Where can I use it?」）。 */
export const SQRAFT_AGENT_USER_AGENT = "Sqraft-Agent";

export class AiProtocolError extends Error {
  constructor(
    readonly code: AiErrorCode,
    readonly status: number | null = null,
    readonly detail: string | null = null,
    readonly retryable = false,
  ) {
    super(detail ?? code);
    this.name = "AiProtocolError";
  }
}

export function openCodePolicy(url: URL): boolean {
  return url.protocol === "https:" && url.origin === "https://opencode.ai" && url.pathname.startsWith("/zen/go/v1/");
}

export function catalogPolicy(url: URL): boolean {
  return url.protocol === "https:" && url.origin === "https://models.dev" && url.pathname === "/api.json";
}

export function statusError(status: number, detail: string | null): AiProtocolError {
  if (status === 401 || status === 403) return new AiProtocolError("auth", status, detail, false);
  if (status === 400 || status === 404 || status === 422) return new AiProtocolError("badRequest", status, detail, false);
  if (status === 429) return new AiProtocolError("rateLimit", status, detail, true);
  if (status >= 500) return new AiProtocolError("server", status, detail, true);
  return new AiProtocolError("unknown", status, detail, false);
}

export function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function isTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { name?: unknown }).name === "TimeoutError") return true;
  const message = String((error as { message?: unknown }).message ?? "");
  return /timeout|timed out|超时/i.test(message);
}

/** 服务端错误摘要：限制长度，吞掉可能回显的 Key。 */
export function sanitizeDetail(value: unknown, apiKey?: string): string | null {
  const text =
    typeof value === "string"
      ? value
      : value instanceof Error
        ? value.message
        : value && typeof value === "object" && "message" in value
          ? String((value as { message?: unknown }).message ?? "")
          : String(value ?? "");
  let clean = text.replace(/\s+/g, " ").trim();
  if (apiKey && apiKey.length >= 4) {
    clean = clean.split(apiKey).join("***");
  }
  if (!clean) return null;
  return clean.length > 240 ? `${clean.slice(0, 240)}…` : clean;
}

export function readErrorMessage(raw: string, apiKey?: string): string | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const err = parsed.error;
    if (err && typeof err === "object") {
      const message = (err as { message?: unknown }).message;
      const code = (err as { code?: unknown }).code;
      if (typeof message === "string" && message.trim()) {
        return sanitizeDetail(typeof code === "string" ? `${code}: ${message}` : message, apiKey);
      }
    }
    if (typeof parsed.message === "string") return sanitizeDetail(parsed.message, apiKey);
  } catch {
    // 非 JSON 错误体按原文截断
  }
  return sanitizeDetail(raw, apiKey);
}

export function networkError(error: unknown, signal?: AbortSignal, apiKey?: string): AiProtocolError {
  if (isAbort(error, signal)) return new AiProtocolError("cancelled", null, null, false);
  if (isTimeout(error)) return new AiProtocolError("timeout", null, sanitizeDetail(error, apiKey), true);
  return new AiProtocolError("network", null, sanitizeDetail(error, apiKey), true);
}

/** SSE 行解析：兼容 CRLF、多行 data、注释与分块 UTF-8。 */
export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];

  push(text: string): string[] {
    this.buffer += text;
    const events: string[] = [];
    for (;;) {
      const nl = this.buffer.indexOf("\n");
      if (nl < 0) break;
      const line = this.buffer.slice(0, nl).replace(/\r$/, "");
      this.buffer = this.buffer.slice(nl + 1);
      if (line === "") {
        if (this.dataLines.length > 0) {
          events.push(this.dataLines.join("\n"));
          this.dataLines = [];
        }
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        this.dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      // event/id/retry 行对本客户端无意义，忽略
    }
    return events;
  }

  flush(): string[] {
    const events: string[] = [];
    if (this.buffer.trim()) {
      const line = this.buffer.replace(/\r$/, "");
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        this.dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      this.buffer = "";
    }
    if (this.dataLines.length > 0) events.push(this.dataLines.join("\n"));
    this.dataLines = [];
    return events;
  }
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AiProtocolError("cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AiProtocolError("cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ChatCallOptions {
  apiKey: string;
  model: string;
  providerId?: string;
  protocol?: AiProviderProtocol;
  baseUrl?: string;
  policy?: HopPolicy;
  maxOutput?: number;
  /** 同一会话内保持稳定，作为 x-opencode-session 头用于路由与提示词缓存 */
  sessionId?: string;
  /** 自报客户端身份，形如 Sqraft-Agent/0.1.7 */
  userAgent?: string;
  messages: AiChatMessage[];
  tools: AiToolDefinition[];
  signal?: AbortSignal;
  /** 注入给单测：默认走 main/net/client.ts 的 requestStream */
  transport?: Transport;
  /** 单测用：跳过真实退避等待 */
  retryDelayMs?: number;
  onDelta?: (delta: { kind: "text" | "reasoning"; text: string }) => void;
}

export interface AiEndpoint {
  providerId?: string;
  protocol?: AiProviderProtocol;
  baseUrl?: string;
  apiKey: string;
  policy?: HopPolicy;
}

export interface ListModelsOptions {
  signal?: AbortSignal;
  transport?: Transport;
  userAgent?: string;
}

export interface ApiModelSummary {
  id: string;
  name: string;
}

export interface CatalogModel {
  vision: boolean;
  toolCall: boolean | null;
  contextWindow: number;
  maxOutput: number;
}

export type ProviderCatalog = Record<string, CatalogModel>;

export function agentHeaders(userAgent?: string, providerId = "opencode-go", sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": userAgent?.trim() || SQRAFT_AGENT_USER_AGENT,
  };
  if (providerId === "opencode-go" && sessionId?.trim()) headers["x-opencode-session"] = sessionId.trim();
  return headers;
}

/** 带自动重试的流式对话：只在还没向 UI 推过增量前重试（最多 2 次退避）。 */
export async function runStreamWithRetry(
  options: ChatCallOptions,
  once: (onDelta: ChatCallOptions["onDelta"]) => Promise<AiAssistantResult>,
): Promise<AiAssistantResult> {
  let emitted = false;
  const onDelta: ChatCallOptions["onDelta"] = (delta) => {
    emitted = true;
    options.onDelta?.(delta);
  };
  const baseDelay = options.retryDelayMs ?? 400;
  let lastError: unknown;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      return await once(onDelta);
    } catch (error) {
      lastError = error;
      const protocol = error instanceof AiProtocolError ? error : new AiProtocolError("unknown", null, sanitizeDetail(error, options.apiKey));
      if (protocol.code === "cancelled" || emitted || !protocol.retryable || attempt >= 2) {
        throw protocol;
      }
      await delay(baseDelay * 2 ** attempt, options.signal);
    }
  }
  throw lastError;
}

export function parseModelListJson(text: string, status: number): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AiProtocolError("badResponse", status, "invalid models response", false);
  }
}

export function dedupeModels(items: Array<{ id?: unknown; name?: unknown }>): ApiModelSummary[] {
  const seen = new Set<string>();
  const out: ApiModelSummary[] = [];
  for (const record of items) {
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : id;
    out.push({ id, name });
  }
  return out;
}

export function usageOf(prompt: unknown, completion: unknown): AiUsage | null {
  if (typeof prompt !== "number" && typeof completion !== "number") return null;
  return {
    promptTokens: typeof prompt === "number" ? prompt : null,
    completionTokens: typeof completion === "number" ? completion : null,
  };
}

export function readLimited(response: import("../net/client").RequestResult, limit: number): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve(new TextDecoder().decode(Buffer.concat(chunks, total)));
    };
    response.stream.on("data", (chunk: Buffer) => {
      const room = limit - total;
      if (room <= 0) {
        response.abort();
        finish();
        return;
      }
      const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(slice);
      total += slice.length;
      if (total >= limit) {
        response.abort();
        finish();
      }
    });
    response.stream.on("end", finish);
    response.stream.on("close", finish);
    response.stream.on("error", finish);
  });
}
