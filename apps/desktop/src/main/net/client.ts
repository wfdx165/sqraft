/**
 * 主进程里唯一的外网出口（ADR-0050）。
 *
 * 为什么不是全局 `fetch`：主进程的 `fetch` 是 Node / undici 实现的，**不读系统代理、
 * 不读 `session.setProxy`、也不认代理环境变量**。实测（Electron 37）同一请求在
 * session 代理指向死端口时照样 200，而 `net.*` 会立刻 `ERR_PROXY_CONNECTION_FAILED`。
 *
 * 为什么不是 `net.fetch`：`net.fetch` 的 `redirect: "manual"` 会直接以
 * "Redirect was cancelled" 失败，自动跟随时 `response.url` 是空串——拿不到终点就无法
 * 逐跳校验白名单。所以用 `net.request`（manual 会发 `redirect` 事件并给出绝对地址）。
 */
import { net } from "electron";
import type { Readable } from "node:stream";
import { t } from "../i18n";
import { isAcceptableRedirect } from "./config";
import { proxyCredentialsFor } from "./credentials";
import { netSession } from "./http-session";

/** 每一跳都必须满足的规则（更新器的域名白名单就在这一层）。 */
export type HopPolicy = (url: URL) => boolean;

export interface RequestOptions {
  method?: "GET" | "HEAD" | "POST";
  headers?: Record<string, string>;
  /** POST 表单 / 小请求体；字符串按 UTF-8 发送 */
  body?: string | Uint8Array;
  /** 中止整条链（下载看门狗、`AbortSignal.timeout`） */
  signal?: AbortSignal;
  /** 逐跳校验；拒绝时立即抛错，不发出这一跳 */
  policy?: HopPolicy;
  /** 默认 3 跳 */
  maxRedirects?: number;
  /** 拿到响应头之前的上限，默认 20 秒；响应体的超时由调用方的 signal 负责 */
  timeoutMs?: number;
}

export interface RequestResult {
  /** 实际拿到响应的地址（重定向之后的终点） */
  url: string;
  status: number;
  headers: Record<string, string | string[]>;
  stream: Readable;
  /** 提前结束这次响应（只关心状态码时用） */
  abort(): void;
}

export interface BytesResult {
  url: string;
  status: number;
  headers: Record<string, string | string[]>;
  bytes: Uint8Array;
}

const DEFAULT_HEAD_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_REDIRECTS = 3;

export function headerOf(headers: Record<string, string | string[]>, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export type HopResult =
  | { kind: "redirect"; location: string }
  | { kind: "response"; result: RequestResult };

/**
 * 发一跳的实现。生产环境是 `requestOnce`（Electron `net`）；
 * 测试注入假实现就能覆盖逐跳校验 / 重定向上限 / 大小上限，不必起 Electron。
 */
export type Transport = (url: URL, options: RequestOptions, deadline: number) => Promise<HopResult>;

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === "string" && reason) return new Error(reason);
  return new Error(t("network.aborted"));
}

/** 发一跳（不跟随重定向）。拿到响应头就 resolve，响应体由调用方消费。 */
function requestOnce(url: URL, options: RequestOptions, deadline: number): Promise<HopResult> {
  return new Promise((resolve, reject) => {
    const request = net.request({
      url: url.toString(),
      method: options.method ?? "GET",
      redirect: "manual",
      session: netSession(),
    });
    for (const [key, value] of Object.entries(options.headers ?? {})) request.setHeader(key, value);
    // 不要手动补 Content-Length：Electron 37 收到手动设置的长度会直接以
    // net::ERR_INVALID_ARGUMENT 失败；`request.end(body)` 会自己算（2026-12 实测）。

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = (): void => {
      finish(() => {
        stop();
        reject(abortError(options.signal!));
      });
    };
    const stop = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };

    if (options.signal?.aborted) {
      reject(abortError(options.signal));
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(
      () =>
        finish(() => {
          stop();
          try {
            request.abort();
          } catch {
            // 已经结束的请求 abort 会抛，忽略
          }
          reject(new Error(t("network.timeout")));
        }),
      Math.max(1, deadline - Date.now()),
    );

    // 代理要求认证：只回我们自己配置的那台代理，站点自身的 401 一律不碰（ADR-0050）
    request.on("login", (authInfo, callback) => {
      const credentials = proxyCredentialsFor(authInfo);
      if (credentials) callback(credentials.username, credentials.password);
      else callback();
    });

    request.on("redirect", (_status, _method, location) => {
      finish(() => {
        stop();
        try {
          request.abort();
        } catch {
          // 同上
        }
        resolve({ kind: "redirect", location });
      });
    });

    request.on("response", (response) => {
      finish(() => {
        stop();
        const stream = response as unknown as Readable;
        resolve({
          kind: "response",
          result: {
            url: url.toString(),
            status: response.statusCode,
            headers: response.headers,
            stream,
            abort: () => {
              // abort 后流会报错：这里先挂一个空处理器，避免变成未捕获异常
              stream.on("error", () => undefined);
              try {
                request.abort();
              } catch {
                // 已经结束
              }
            },
          },
        });
      });
    });

    request.on("error", (error) => finish(() => {
      stop();
      reject(error);
    }));

    request.end(
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : Buffer.from(options.body),
    );
  });
}

const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
  "x-goog-api-key",
]);

function stripSensitiveHeaders(options: RequestOptions): RequestOptions {
  if (!options.headers) return options;
  const headers = Object.fromEntries(
    Object.entries(options.headers).filter(([key]) => !SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())),
  );
  return { ...options, headers };
}

/** 默认禁止任何中间缓存复用响应；调用方显式给出的 cache-control 优先（大小写不敏感）。 */
function withNoStoreHeader(options: RequestOptions): RequestOptions {
  const headers = { ...(options.headers ?? {}) };
  const hasCacheControl = Object.keys(headers).some((key) => key.toLowerCase() === "cache-control");
  if (!hasCacheControl) headers["cache-control"] = "no-store";
  return { ...options, headers };
}

/**
 * 发请求并跟随重定向：每一跳都过 `policy`，最多 `maxRedirects` 跳。
 * 返回的是**最终响应**，响应体留给调用方（下载要边收边算哈希）。
 * `transport` 只在测试里替换（默认走 Electron `net`）。
 */
export async function requestStream(
  rawUrl: string,
  options: RequestOptions = {},
  transport: Transport = requestOnce,
): Promise<RequestResult> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_HEAD_TIMEOUT_MS);
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new Error(t("network.invalidUrl"));
  }
  let hopOptions = withNoStoreHeader(options);
  let hopStartedAt = current.origin;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.policy && !options.policy(current)) {
      throw new Error(t("network.hostNotAllowed", { url: current.toString() }));
    }
    const next = await transport(current, hopOptions, deadline);
    if (next.kind === "response") {
      wireAbort(next.result, options.signal);
      return next.result;
    }
    let target: URL;
    try {
      target = new URL(next.location, current);
    } catch {
      throw new Error(t("network.redirectInvalid"));
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      throw new Error(t("network.redirectInvalid"));
    }
    // https → http 的降级单独报：它比"协议不认识"更值得人警惕
    if (!isAcceptableRedirect(current, target)) {
      throw new Error(t("network.redirectInsecure"));
    }
    // 跨 origin 重定向绝不携带凭据（Authorization / Cookie / 代理认证）
    if (target.origin !== hopStartedAt) {
      hopOptions = stripSensitiveHeaders(hopOptions);
      hopStartedAt = target.origin;
    }
    current = target;
  }
  throw new Error(t("network.tooManyRedirects"));
}

/** 响应头回来之后，signal 仍然要能中止正在读的响应体。 */
function wireAbort(result: RequestResult, signal: AbortSignal | undefined): void {
  if (!signal) return;
  if (signal.aborted) {
    result.abort();
    return;
  }
  const onAbort = (): void => result.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const detach = (): void => signal.removeEventListener("abort", onAbort);
  result.stream.once("end", detach);
  result.stream.once("close", detach);
}

/** 读完整个响应体并返回字节（`latest.json` 这类小文件）。 */
export async function requestBytes(
  rawUrl: string,
  options: RequestOptions & { maxBytes?: number } = {},
  transport?: Transport,
): Promise<BytesResult> {
  const limit = options.maxBytes ?? 1_000_000;
  const response = await requestStream(rawUrl, options, transport);
  const declared = Number(headerOf(response.headers, "content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    response.abort();
    throw new Error(t("network.tooLarge"));
  }

  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    response.stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        response.abort();
        reject(new Error(t("network.tooLarge")));
        return;
      }
      chunks.push(chunk);
    });
    response.stream.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks, total))));
    response.stream.on("error", (error: Error) => reject(error));
    response.stream.on("aborted", () => reject(new Error(t("network.aborted"))));
  });

  return { url: response.url, status: response.status, headers: response.headers, bytes };
}

/** 只要状态码：拿到响应头就断开，不读响应体（"测试连接"用）。 */
export async function requestStatus(
  rawUrl: string,
  options: RequestOptions = {},
  transport?: Transport,
): Promise<number> {
  const response = await requestStream(rawUrl, options, transport);
  const status = response.status;
  response.abort();
  return status;
}
