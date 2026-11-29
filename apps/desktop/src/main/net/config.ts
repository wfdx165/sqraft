/**
 * 网络代理的纯逻辑（不碰 Electron / 文件系统，可在 Node 下直接测）。
 *
 * 三档模式（ADR-0050）：跟随系统 / 直连 / 手动。手动与环境变量都翻译成
 * Chromium 的 `fixed_servers` 规则；凭据不进 `proxyRules`（Chromium 不接受），
 * 由 `login` 事件应答。
 *
 * 环境变量只作最低优先级：Chromium 自己从不读它们，所以命中了要由这里翻成规则。
 */
import type { MessageKey } from "../../shared/i18n";
import type { NetworkErrorKind, ProxyMode, ProxySource } from "../../shared/ipc";

export type ProxyScheme = "http" | "https" | "socks5";

const PROXY_SCHEMES: readonly ProxyScheme[] = ["http", "https", "socks5"];
const DEFAULT_PORTS: Record<ProxyScheme, number> = { http: 80, https: 443, socks5: 1080 };

export interface ProxyAddress {
  scheme: ProxyScheme;
  host: string;
  port: number;
}

/** 存进 `preferences.json` 的形状；`password` 是 safeStorage 密文的 base64。 */
export interface StoredNetworkPreferences {
  mode?: ProxyMode;
  url?: string;
  bypass?: string[];
  username?: string;
  password?: string;
}

/** 下发给 `session.setProxy()` 的形状（与 Electron 的 ProxyConfig 结构一致）。 */
export interface SessionProxyConfig {
  mode: "system" | "direct" | "fixed_servers";
  proxyRules?: string;
  proxyBypassRules?: string;
}

export interface ResolvedProxy {
  source: ProxySource;
  config: SessionProxyConfig;
  /** 手动 / 环境变量生效时的地址（凭据由 login 事件补，不在这里） */
  address: ProxyAddress | null;
  /** 展示给用户的地址，如 `http://127.0.0.1:7890` */
  display: string | null;
  /** 命中的环境变量名 */
  envVariable: string | null;
  /** 用户追加的绕过条目（不含默认项） */
  bypass: string[];
  /** 手动地址无效时的兜底标记：已经退回系统代理 */
  invalidManualUrl: boolean;
}

export type ProxyUrlProblem = "scheme" | "host" | "port" | "credentials" | "path";

export type ProxyUrlCheck = { ok: true; address: ProxyAddress } | { ok: false; problem: ProxyUrlProblem };

/** 地址写错时的提示文案（四语字典里都有）。 */
export function proxyProblemKey(problem: ProxyUrlProblem): MessageKey {
  switch (problem) {
    case "scheme":
      return "network.invalidScheme";
    case "host":
      return "network.invalidHost";
    case "port":
      return "network.invalidPort";
    case "credentials":
      return "network.invalidCredentials";
    default:
      return "network.invalidPath";
  }
}

/**
 * 手动地址只接受 `http://` / `https://` / `socks5://` + 主机 + 端口。
 *
 * 不做 `http=…;https=…` 的分协议写法：Chromium 的 `proxyRules` 语法出错时是
 * **静默失败**（请求直接不走代理），界面上没人能看出问题，所以在保存时就挡掉。
 */
export function checkProxyUrl(raw: string | null | undefined): ProxyUrlCheck {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, problem: "scheme" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    // `new URL` 对超范围端口直接抛错：分开报，用户才知道是端口而不是协议写错
    const portMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*?:(\d+)(?:[/?#]|$)/i.exec(text);
    if (portMatch && Number(portMatch[1]) > 65535) return { ok: false, problem: "port" };
    return { ok: false, problem: "scheme" };
  }
  const scheme = url.protocol.replace(/:$/, "").toLowerCase();
  if (!PROXY_SCHEMES.includes(scheme as ProxyScheme)) return { ok: false, problem: "scheme" };
  if (url.username || url.password) return { ok: false, problem: "credentials" };
  // 代理地址不允许带路径 / 查询（`socks5://` 这类非特殊协议的 pathname 可能是空串）
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) return { ok: false, problem: "path" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, problem: "host" };
  const port = url.port ? Number(url.port) : DEFAULT_PORTS[scheme as ProxyScheme];
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, problem: "port" };
  return { ok: true, address: { scheme: scheme as ProxyScheme, host, port } };
}

/**
 * 重定向只允许同级或更强：`https:` 不许降到 `http:`。
 *
 * 域名白名单管的是"去哪"，管不了"降级到明文"——被中间人接管的代理完全可以把
 * 一次 https 请求 302 到 http，白名单主机照样通过。所以这一条必须单独拦。
 */
export function isAcceptableRedirect(from: URL, to: URL): boolean {
  return !(from.protocol === "https:" && to.protocol !== "https:");
}

/** 展示与 `proxyRules` 共用的地址文本；IPv6 要带方括号。 */
export function proxyAddressText(address: ProxyAddress): string {
  const host = address.host.includes(":") ? `[${address.host}]` : address.host;
  return `${address.scheme}://${host}:${address.port}`;
}

/** 永远绕过的目标：回环与"不带点的主机名"（MCP 端点就在这个范围里）。 */
const BASE_BYPASS = ["<local>", "127.0.0.1"] as const;

const BYPASS_PATTERN = /^[A-Za-z0-9.*:/[\]_<>-]+$/;

/** 规范化用户追加的绕过条目：去空、去重、限长、拒绝含空格或分隔符的写法。 */
export function normalizeBypass(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().slice(0, 200);
    if (!text || !BYPASS_PATTERN.test(text)) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= 32) break;
  }
  return out;
}

/** 合并默认项后的 `proxyBypassRules`。 */
export function bypassRulesText(list: readonly string[]): string {
  return [...BASE_BYPASS, ...normalizeBypass(list)].join(",");
}

/** `NO_PROXY` / `no_proxy`：逗号分隔，** 表示全部绕过。 */
export function parseNoProxy(raw: string | null | undefined): { rules: string[]; bypassAll: boolean } {
  if (typeof raw !== "string") return { rules: [], bypassAll: false };
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    rules: normalizeBypass(parts.filter((part) => part !== "*")),
    bypassAll: parts.includes("*"),
  };
}

/** 环境变量里的代理：只认 https_proxy / http_proxy / all_proxy（大小写两种写法）。 */
export function envProxyOf(env: Record<string, string | undefined>): { variable: string; url: string } | null {
  const names = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
  ] as const;
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return { variable: name, url: value };
  }
  return null;
}

/** 环境变量里的地址常见 `127.0.0.1:7890` 这种没有协议的写法。 */
function withScheme(raw: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
}

/**
 * 决定这一次要下发给 Chromium 的代理配置。
 *
 * 优先级：手动 > 环境变量（仅"跟随系统"档）> 系统设置。"直连"档不参与任何兜底，
 * 用户显式选了直连就必须直连（ADR-0050）。
 */
export function resolveProxy(input: {
  prefs: StoredNetworkPreferences;
  env: Record<string, string | undefined>;
}): ResolvedProxy {
  const mode = input.prefs.mode ?? "system";
  const bypass = normalizeBypass(input.prefs.bypass);

  if (mode === "direct") {
    return {
      source: "direct",
      config: { mode: "direct" },
      address: null,
      display: null,
      envVariable: null,
      bypass,
      invalidManualUrl: false,
    };
  }

  let invalidManualUrl = false;
  if (mode === "manual") {
    const manual = checkProxyUrl(input.prefs.url);
    if (manual.ok) {
      return {
        source: "manual",
        config: {
          mode: "fixed_servers",
          proxyRules: proxyAddressText(manual.address),
          proxyBypassRules: bypassRulesText(bypass),
        },
        address: manual.address,
        display: proxyAddressText(manual.address),
        envVariable: null,
        bypass,
        invalidManualUrl: false,
      };
    }
    // 手填地址坏了：退回跟随系统，界面负责提示（不改用户存的原文，改回就好）
    invalidManualUrl = true;
  }

  const envHit = mode === "manual" ? null : envProxyOf(input.env);
  if (envHit) {
    const noProxy = parseNoProxy(input.env.NO_PROXY ?? input.env.no_proxy);
    const envAddress = checkProxyUrl(withScheme(envHit.url));
    if (noProxy.bypassAll) {
      return {
        source: "env",
        config: { mode: "direct" },
        address: null,
        display: null,
        envVariable: envHit.variable,
        bypass,
        invalidManualUrl,
      };
    }
    if (envAddress.ok) {
      return {
        source: "env",
        config: {
          mode: "fixed_servers",
          proxyRules: proxyAddressText(envAddress.address),
          proxyBypassRules: bypassRulesText([...bypass, ...noProxy.rules]),
        },
        address: envAddress.address,
        display: proxyAddressText(envAddress.address),
        envVariable: envHit.variable,
        bypass,
        invalidManualUrl,
      };
    }
  }

  return {
    source: "system",
    config: { mode: "system" },
    address: null,
    display: null,
    envVariable: null,
    bypass,
    invalidManualUrl,
  };
}

/** 从 `preferences.json` 读出来的任意值里挑出可用字段；坏值一律丢弃。 */
export function normalizeStoredNetwork(value: unknown): StoredNetworkPreferences {
  if (!value || typeof value !== "object") return { mode: "system" };
  const raw = value as Record<string, unknown>;
  const mode: ProxyMode = raw.mode === "direct" || raw.mode === "manual" ? raw.mode : "system";
  const next: StoredNetworkPreferences = { mode };
  if (typeof raw.url === "string" && raw.url.trim()) next.url = raw.url.trim().slice(0, 300);
  const bypass = normalizeBypass(raw.bypass);
  if (bypass.length > 0) next.bypass = bypass;
  if (typeof raw.username === "string" && raw.username.trim()) next.username = raw.username.trim().slice(0, 200);
  if (typeof raw.password === "string" && raw.password) next.password = raw.password.slice(0, 4096);
  return next;
}

/** 错误链（`fetch` / Chromium 的真实原因几乎都在 `cause` 里），日志与提示共用。 */
export function errorChainText(error: unknown, limit = 600): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      parts.push(`${current.name}: ${current.message}`);
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" <- ").slice(0, limit);
}

/**
 * 归一成几类，供界面给"人话"与日志聚合。
 * 先判认证：代理认证失败的报文里同时带 proxy 字样，顺序反了会全被归成 proxy。
 */
export function classifyNetworkError(error: unknown): NetworkErrorKind {
  const text = errorChainText(error).toLowerCase();
  if (/err_proxy_auth|unsupported_proxy|proxy.*407|407.*proxy/.test(text)) return "auth";
  if (/err_cert|err_ssl|certificate|ssl_|self.signed/.test(text)) return "tls";
  if (/err_proxy|err_tunnel|mandatory_proxy|proxy_connection/.test(text)) return "proxy";
  if (/err_name_not_resolved|err_name_resolution_failed|enotfound|eai_again/.test(text)) return "dns";
  if (/timeout|timed_out|etimedout|aborted|err_connection_timed_out/.test(text)) return "timeout";
  return "other";
}

/** 错误分类对应的界面文案 key（更新面板与"测试连接"共用）。 */
export function networkErrorKey(kind: NetworkErrorKind): MessageKey {
  switch (kind) {
    case "proxy":
      return "network.error.proxy";
    case "auth":
      return "network.error.auth";
    case "dns":
      return "network.error.dns";
    case "timeout":
      return "network.error.timeout";
    case "tls":
      return "network.error.tls";
    default:
      return "network.error.other";
  }
}

/**
 * 手动检查失败时要不要提示"去改代理"：
 * 只在**不是**跟随系统、且错误属于连接类时给出——跟随系统时我们无从判断系统代理是否有问题。
 */
export function proxyHintOf(kind: NetworkErrorKind, source: ProxySource): boolean {
  if (source === "system") return false;
  return kind === "proxy" || kind === "auth";
}
