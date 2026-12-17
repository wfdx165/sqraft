/**
 * 网络代理的 Electron 胶水（ADR-0050）。
 *
 * - 一处配置同时作用于 `session.defaultSession` 与出网无缓存 session
 *   （`http-session.ts`，账号 / 更新 / 外链图共用）：更新检查、更新包下载、外链图，
 *   以及账号登录都自动继承；MCP 走 `127.0.0.1`，由默认绕过规则挡在外面。
 * - 改设置立即生效：`setProxy` 只影响新请求，所以**代理规则变化**时还要
 *   `closeAllConnections()` 掐掉挂在旧代理上的连接。代价是正在进行的下载会失败
 *   （由看门狗收尾、下次检查重来），这是"立即生效"的必要开销，不是 bug；
 *   只改凭据 / 绕过列表时不掐连接，不打断在途下载。
 * - 绝不自动回退：用户配了代理就必须走代理，连不上就按错误分类提示。
 */
import { app, ipcMain, safeStorage, session } from "electron";
import {
  CHANNELS,
  type NetworkErrorKind,
  type NetworkSaveInput,
  type NetworkSaveResult,
  type NetworkState,
  type NetworkTestResult,
  type ProxyMode,
  type ProxySource,
} from "../../shared/ipc";
import { t } from "../i18n";
import { logApp } from "../mcp/log";
import { networkPreferences, patchNetworkPreferences } from "../recent-state";
import { isTrustedUpdateUrl, latestApiUrl } from "../updater/protocol";
import { apiOrigin } from "../origins";
import {
  checkProxyUrl,
  classifyNetworkError,
  errorChainText,
  normalizeBypass,
  normalizeStoredNetwork,
  proxyAddressText,
  proxyProblemKey,
  resolveProxy,
  type ResolvedProxy,
  type StoredNetworkPreferences,
} from "./config";
import { requestStatus } from "./client";
import { proxyCredentialsFor, setActiveProxyCredentials } from "./credentials";
import { netSession } from "./http-session";
import { probeSystemProxy } from "./system-proxy";

let prefs: StoredNetworkPreferences = { mode: "system" };
let resolved: ResolvedProxy = resolveProxy({ prefs, env: {} });
/** 上一次真正下发给 Chromium 的规则：只有它变了才值得掐掉旧连接 */
let appliedRules = "";
/** 密码存着但解不开：换了机器或系统钥匙串不可用，界面要提示重填 */
let passwordUnreadable = false;
let loginBound = false;

/** 当前生效来源：更新器用它决定失败时要不要给"检查代理"的提示。 */
export function proxySource(): ProxySource {
  return resolved.source;
}

/** 密码只解一次：既用于写进登录应答，也决定凭据是否可用。 */
function readPassword(): string | null {
  passwordUnreadable = false;
  const stored = prefs.password;
  if (!stored) return null;
  if (!safeStorage.isEncryptionAvailable()) {
    passwordUnreadable = true;
    return null;
  }
  try {
    return safeStorage.decryptString(Buffer.from(stored, "base64"));
  } catch {
    passwordUnreadable = true;
    return null;
  }
}

async function applyProxy(reason: "init" | "settings"): Promise<void> {
  resolved = resolveProxy({ prefs, env: process.env });
  const password = readPassword();
  const username = prefs.username?.trim() ?? "";
  setActiveProxyCredentials(
    resolved.address && username && password
      ? { host: resolved.address.host, port: resolved.address.port, username, password }
      : null,
  );

  const httpSession = netSession();
  await Promise.all([
    session.defaultSession.setProxy(resolved.config),
    httpSession.setProxy(resolved.config),
  ]);
  // 已建立的连接仍挂在旧代理上：规则变了就关掉它们，新请求才会按新配置走。
  // 代价是进行中的下载会失败（由看门狗收尾，下次检查重来）——所以只在规则**真的**变化时做：
  // 只改用户名 / 密码 / 绕过列表时没有旧连接要放弃，别白白打断正在跑的下载。
  const nextRules = JSON.stringify(resolved.config);
  if (nextRules !== appliedRules) {
    session.defaultSession.closeAllConnections();
    httpSession.closeAllConnections();
    appliedRules = nextRules;
  }

  logApp("info", "proxy: applied", {
    reason,
    mode: prefs.mode ?? "system",
    source: resolved.source,
    rules: resolved.display ?? undefined,
    envVariable: resolved.envVariable ?? undefined,
    auth: Boolean(username && password),
    passwordUnreadable: passwordUnreadable || undefined,
    invalidManualUrl: resolved.invalidManualUrl || undefined,
  });
}

/**
 * 代理要求认证时自动应答。
 *
 * 只应答**我们配置的那台代理**（`isProxy` + 主机 / 端口一致），站点自身的 401
 * 一律保持默认行为（取消），否则等于把凭据交给任意一台服务器。
 */
function registerSessionLogin(): void {
  if (loginBound) return;
  loginBound = true;
  app.on("login", (event, _contents, _details, authInfo, callback) => {
    const credentials = proxyCredentialsFor(authInfo);
    if (!credentials) return;
    event.preventDefault();
    callback(credentials.username, credentials.password);
  });
}

/** 启动时应用一次：必须早于更新器的第一次检查（启动后 5 秒）。 */
export async function initProxy(): Promise<void> {
  prefs = normalizeStoredNetwork(networkPreferences());
  registerSessionLogin();
  try {
    await applyProxy("init");
  } catch (error) {
    // 配置本身有问题也不能挡住启动：退回 Chromium 的默认（跟随系统）
    logApp("error", "proxy: apply failed", { error: errorChainText(error) });
  }
}

export async function networkState(): Promise<NetworkState> {
  return {
    prefs: {
      mode: prefs.mode ?? "system",
      url: prefs.url ?? null,
      bypass: normalizeBypass(prefs.bypass),
      username: prefs.username ?? null,
      hasPassword: Boolean(prefs.password),
      passwordUnreadable,
    },
    effective: {
      source: resolved.source,
      display: resolved.display,
      envVariable: resolved.envVariable,
      bypass: resolved.bypass,
    },
    system: await probeSystemProxy(),
  };
}

/** 保存网络设置：先校验再落盘，最后立即应用；任何一步失败都保留旧配置。 */
export async function saveNetwork(raw: unknown): Promise<NetworkSaveResult> {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<NetworkSaveInput>;
  const mode: ProxyMode = input.mode === "manual" || input.mode === "direct" ? input.mode : "system";
  const next: StoredNetworkPreferences = { mode };
  const bypass = normalizeBypass(input.bypass);
  if (bypass.length > 0) next.bypass = bypass;

  if (mode === "manual") {
    const text = typeof input.url === "string" ? input.url.trim() : "";
    if (!text) return { ok: false, error: t("network.urlRequired"), state: null };
    const check = checkProxyUrl(text);
    if (!check.ok) return { ok: false, error: t(proxyProblemKey(check.problem)), state: null };
    next.url = proxyAddressText(check.address);
  }

  const username = typeof input.username === "string" ? input.username.trim().slice(0, 200) : "";
  if (username) next.username = username;

  if (input.password === null) {
    // 显式清空
  } else if (typeof input.password === "string" && input.password.length > 0) {
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: t("network.passwordUnsupported"), state: null };
    }
    next.password = safeStorage.encryptString(input.password.slice(0, 512)).toString("base64");
  } else if (username && prefs.password) {
    // 没改密码：沿用旧密文
    next.password = prefs.password;
  }
  // 没有用户名就用不上密码：一并清掉，避免留下无人认领的密文
  if (!username) delete next.password;

  // 先应用、再落盘：apply 失败就把内存配置回滚到旧值，磁盘上不会留下"启动了却用不了"的配置
  const previous = prefs;
  prefs = next;
  try {
    await applyProxy("settings");
  } catch (error) {
    prefs = previous;
    await applyProxy("settings").catch(() => undefined);
    logApp("error", "proxy: apply failed", { error: errorChainText(error) });
    return { ok: false, error: t("network.saveFailed"), state: await networkState() };
  }
  try {
    await patchNetworkPreferences(next);
  } catch (error) {
    // 已经生效但没落盘：本次会话可用，重启后回到旧配置。如实报错，不假装成功
    logApp("warn", "proxy: save failed", { error: errorChainText(error) });
    return { ok: false, error: t("network.saveFailed"), state: await networkState() };
  }
  return { ok: true, error: null, state: await networkState() };
}

/**
 * 测试连接：和更新器打同一个地址、同一条代码路径（`requestStream` + 域名白名单），
 * 否则"测试通过、更新仍然失败"这种最气人的情况一定会出现。
 */
export async function testNetwork(): Promise<NetworkTestResult> {
  const started = Date.now();
  try {
    const status = await requestStatus(latestApiUrl(apiOrigin()), {
      policy: (url) => isTrustedUpdateUrl(url, { allowLocalHttp: !app.isPackaged }),
      timeoutMs: 15_000,
      headers: { accept: "application/json" },
    });
    const ms = Date.now() - started;
    logApp("info", "proxy: test ok", { status, ms, source: resolved.source });
    return { ok: status >= 200 && status < 400, status, ms, error: null, kind: null };
  } catch (error) {
    const kind: NetworkErrorKind = classifyNetworkError(error);
    const message = errorChainText(error);
    logApp("warn", "proxy: test failed", { kind, source: resolved.source, error: message });
    return { ok: false, status: null, ms: Date.now() - started, error: message, kind };
  }
}

export function registerNetworkChannels(): void {
  ipcMain.handle(CHANNELS.networkState, () => networkState());
  ipcMain.handle(CHANNELS.networkSet, (_event, raw: unknown) => saveNetwork(raw));
  ipcMain.handle(CHANNELS.networkTest, () => testNetwork());
}
