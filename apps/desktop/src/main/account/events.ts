/**
 * 桌面端账号事件流（SSE）。
 *
 * 只负责「连上、解析、把失效码交出去」；重连、转场都在 index.ts。
 * 出网同样走宿主注入的 `open`（生产是 `net/client` 的 `requestStream`），
 * 测试注入假实现即可，不需要 Electron。
 */
import type { RequestOptions, RequestResult } from "../net/client";
import { sameOriginPolicy } from "../net/same-origin";
import { AccountApiError } from "./api";

export interface EventsDeps {
  baseUrl: string;
  open: (url: string, options: RequestOptions) => Promise<RequestResult>;
}

/** 收不到任何字节（含 keepalive）就认为连接已死。 */
const IDLE_TIMEOUT_MS = 60_000;
const MAX_ENVELOPE_BYTES = 256 * 1024;
/** 断线重连的等待阶梯，走到头固定 30 秒。 */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

/** 第 attempt 次重连前要等多久（attempt 从 0 开始）。 */
export function retryDelayMs(attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), RETRY_DELAYS_MS.length - 1);
  return RETRY_DELAYS_MS[index]!;
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/api/front/auth/events`;
}

function headerOf(headers: Record<string, string | string[]>, name: string): string {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

/** 解析一个 SSE 块里的 `event:` / `data:`，返回失效码；无事件或非 revoke 时返回 null。 */
export function parseEventBlock(block: string): number | null {
  let eventName = "";
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
  }
  if (eventName && eventName !== "revoke") return null;
  if (dataLines.length === 0) return null;
  const payload = dataLines.join("\n").trim();
  try {
    const parsed = JSON.parse(payload) as { code?: unknown };
    if (typeof parsed.code === "number") return parsed.code;
  } catch {
    // 非法载荷忽略，下一次事件继续
  }
  return null;
}

async function readEnvelopeCode(stream: AsyncIterable<unknown>): Promise<number | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > MAX_ENVELOPE_BYTES) break;
    chunks.push(bytes);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { code?: unknown };
    return typeof parsed.code === "number" && parsed.code !== 0 ? parsed.code : null;
  } catch {
    return null;
  }
}

async function readEvents(
  result: RequestResult,
  onRevoke: (code: number) => void | Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let buffer = "";
  let idle: ReturnType<typeof setTimeout> | null = null;
  const armIdle = (): void => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => result.abort(), IDLE_TIMEOUT_MS);
  };
  armIdle();

  try {
    for await (const chunk of result.stream as AsyncIterable<Buffer>) {
      if (signal.aborted) return;
      armIdle();
      buffer += chunk.toString("utf8");

      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary && boundary.index >= 0) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const code = parseEventBlock(block);
        if (code !== null) {
          await onRevoke(code);
          return;
        }
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
    }
  } finally {
    if (idle) clearTimeout(idle);
  }
}

/**
 * 建立事件流并阻塞到断开。收到失效事件时调用 `onRevoke` 后返回；
 * 鉴权失败按统一信封抛 `AccountApiError(code)`；网络问题原样抛出。
 */
export async function subscribe(
  deps: EventsDeps,
  token: string,
  onRevoke: (code: number) => void | Promise<void>,
  signal: AbortSignal,
  onOpen?: () => void,
): Promise<void> {
  const result = await deps.open(endpoint(deps.baseUrl), {
    headers: {
      accept: "text/event-stream",
      authorization: `Bearer ${token}`,
    },
    signal,
    timeoutMs: 20_000,
    policy: sameOriginPolicy(deps.baseUrl),
  });

  try {
    if (result.status !== 200) throw new AccountApiError(null);

    const contentType = headerOf(result.headers, "content-type").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
      throw new AccountApiError(await readEnvelopeCode(result.stream as AsyncIterable<unknown>));
    }

    onOpen?.();
    await readEvents(result, onRevoke, signal);
  } finally {
    result.abort();
  }
}

export interface EventLoopOptions {
  signal: AbortSignal;
  connect: (
    onRevoke: (code: number) => void | Promise<void>,
    onOpen: () => void,
  ) => Promise<void>;
  onRevoke: (code: number) => void | Promise<void>;
  onError?: (error: unknown) => void | Promise<void>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** 收到终止事件 / 会话已变时返回 true，不再重连 */
  shouldStop?: () => boolean;
}

/**
 * 事件流主循环：连接成功才把重连退避归零，失败按退避阶梯重试。
 * 抽出纯函数便于用假时钟测试；Electron / 网络细节由调用方注入。
 */
export async function runEventLoop(options: EventLoopOptions): Promise<void> {
  const { signal, connect, onRevoke, onError, sleep, shouldStop } = options;
  let attempt = 0;
  while (!signal.aborted) {
    try {
      await connect(onRevoke, () => {
        attempt = 0;
      });
    } catch (error) {
      if (signal.aborted) return;
      await onError?.(error);
    }
    if (signal.aborted || shouldStop?.()) return;
    await sleep(retryDelayMs(attempt), signal);
    if (signal.aborted) return;
    attempt += 1;
  }
}
