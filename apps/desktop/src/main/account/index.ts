/**
 * 账号控制器（主进程真源）。
 *
 * - 令牌、设备身份、离线窗口、登录流程都在这里；渲染层只拿 `AccountSnapshot`。
 * - 出网只走 `net/client`（ADR-0050）；接口细节在 `api.ts`。
 * - 转场（退出 / 过期 / 解绑 / 停用）先让渲染层保存 / 关闭文档，再清会话。
 */
import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  CHANNELS,
  type AccountActionResult,
  type AccountEndReason,
  type AccountErrorKind,
  type AccountPhase,
  type AccountSnapshot,
  type AccountTransitionRequest,
  type AccountView,
  type LoginView,
} from "../../shared/ipc";
import { logApp } from "../mcp/log";
import { requestBytes, requestStream } from "../net/client";
import { apiOrigin, appOrigin } from "../origins";
import { requestOpen } from "../recent-state";
import { syncMcpWithAccount } from "../mcp";
import {
  AccountApiError,
  exchange,
  latest,
  logout as apiLogout,
  validate,
  type AccountApiDeps,
  type ExchangeData,
} from "./api";
import { runEventLoop, subscribe as subscribeEvents, type EventsDeps } from "./events";
import { defaultDeviceEnv, resolveDeviceIdentity } from "./device";
import { accountErrorKind, computeAccountPhase, daysLeft, type PhaseInput } from "./phase";
import {
  clearPending,
  clearSession,
  loadAccount,
  saveAccount,
  withPending,
  withSession,
  type AccountFallback,
  type StoreDeps,
} from "./store";
import type { CryptoPort, StoredAccount } from "./types";

const PENDING_TTL_MS = 5 * 60_000;
const VALIDATE_INTERVAL_MS = 6 * 60 * 60_000;
const PHASE_TICK_MS = 60_000;
const TRANSITION_TIMEOUT_MS = 60_000;
const DAY_SECONDS = 86_400;

const cryptoPort: CryptoPort = {
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encryptString: (plain) => safeStorage.encryptString(plain),
  decryptString: (cipher) => safeStorage.decryptString(cipher),
};

function storeDeps(): StoreDeps {
  return { file: join(app.getPath("userData"), "account.json"), crypto: cryptoPort };
}

function apiDeps(): AccountApiDeps {
  return { baseUrl: apiOrigin(), request: requestBytes };
}

let stored: StoredAccount | null = null;
let token: string | null = null;
let loaded = false;
let loginPhase: LoginView["phase"] = "idle";
let loginStartedAt: number | null = null;
let deviceFull: { used: number; limit: number } | null = null;
let errorCode: number | null = null;
let errorKind: AccountErrorKind | null = null;
let attemptsLeft: number | null = null;
/** 6 位码只在内存：设备已满「重新检查」要用，但绝不落盘。 */
let pendingCode: string | null = null;
/** 登录门期间双击 / 第二实例带来的文件，登录成功后只开一个。 */
let queuedOpen: string | null = null;
/** 冷启动时 `open-url` 可能早于 ready。 */
let pendingProtocol: string | null = null;
let validateTimer: ReturnType<typeof setTimeout> | null = null;
let phaseTimer: ReturnType<typeof setInterval> | null = null;
let validateInFlight: Promise<boolean> | null = null;
let eventsAbort: AbortController | null = null;
let ending = false;
let lastPhase: AccountPhase | null = null;
let transitionSeq = 0;
const transitionWaiters = new Map<number, (ok: boolean) => void>();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function view(): AccountView {
  const account = stored?.account ?? null;
  const signedIn = Boolean(token && account && stored?.session);
  const locked = account?.state === 2;
  const input: PhaseInput = {
    nowMs: Date.now(),
    serverOffsetSec: stored?.session?.serverOffset ?? 0,
    validatedAt: stored?.session?.validatedAt ?? null,
    offlineValidUntil: stored?.session?.offlineValidUntil ?? null,
    graceUntil: stored?.session?.graceUntil ?? null,
    locked,
  };
  const phase = signedIn ? computeAccountPhase(input) : "ok";
  return {
    signedIn,
    emailMasked: account?.emailMasked ?? null,
    state: locked ? "disabled" : "active",
    phase,
    readOnly: signedIn && phase === "readOnly",
    seat: stored?.seat ?? null,
    expiresAt: stored?.expiresAt ?? null,
    offlineValidUntil: stored?.session?.offlineValidUntil ?? null,
    graceUntil: stored?.session?.graceUntil ?? null,
    daysLeft: signedIn ? daysLeft(input) : null,
    deviceName: stored?.device.name ?? null,
  };
}

function loginView(): LoginView {
  return {
    phase: loginPhase,
    startedAt: loginStartedAt,
    deviceFull,
    errorCode,
    errorKind,
    attemptsLeft,
  };
}

export function accountSnapshot(): AccountSnapshot {
  return { view: view(), login: loginView() };
}

export function isSignedIn(): boolean {
  return view().signedIn;
}

export function isLocked(): boolean {
  return view().phase === "locked";
}

export function isReadOnly(): boolean {
  return view().readOnly;
}

export function accountPhase(): AccountPhase {
  return view().phase;
}

function broadcast(): void {
  const snapshot = accountSnapshot();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(CHANNELS.accountChanged, snapshot);
  }
}

async function persist(): Promise<void> {
  if (!stored) return;
  try {
    await saveAccount(storeDeps(), stored, token);
  } catch (error) {
    logApp("warn", "account persist failed", { error: messageOf(error) });
  }
}

function result(ok: boolean, code: number | null, error: AccountErrorKind | null): AccountActionResult {
  return { ok, code, error, snapshot: accountSnapshot() };
}

function refreshMcp(): void {
  const current = view();
  void syncMcpWithAccount({ signedIn: current.signedIn, locked: current.phase === "locked" }).catch((error) => {
    logApp("warn", "account mcp sync failed", { error: messageOf(error) });
  });
}

function openQueued(): void {
  if (!queuedOpen) return;
  const path = queuedOpen;
  queuedOpen = null;
  requestOpen(path);
}

/** 文件打开闸门：未登录时只排队一个，锁定直接拒绝。 */
export function acceptOpen(path: string): boolean {
  const current = view();
  if (current.signedIn && current.phase !== "locked") return true;
  if (!current.signedIn) queuedOpen = path;
  return false;
}

/** 应用启动时调用；必须早于 createWindow，让首帧就知道登录状态。 */
export async function initAccount(): Promise<void> {
  const identity = await resolveDeviceIdentity(defaultDeviceEnv(app.getVersion()));
  const fallback: AccountFallback = { device: identity.device, machineKey: identity.machineKey };
  const loadedResult = await loadAccount(storeDeps(), fallback);
  stored = loadedResult.account;
  token = loadedResult.token;
  loaded = true;

  if (loadedResult.problem !== "none" && loadedResult.problem !== "missing") {
    logApp("warn", "account load problem", { problem: loadedResult.problem });
  }
  if (loadedResult.problem === "no-crypto") {
    loginPhase = "error";
    errorKind = "keychain";
  }

  if (stored.pending) {
    if (Date.now() - stored.pending.startedAt > PENDING_TTL_MS) {
      stored = clearPending(stored);
      loginPhase = "expired";
      errorKind = "codeExpired";
      errorCode = 2012;
      await persist();
    } else {
      loginPhase = "waiting";
      loginStartedAt = stored.pending.startedAt;
    }
  }

  if (token && stored.session && stored.account?.state !== 2) void validateNow();
  startValidateTimer();
  ensureEvents();
  // 单窗口应用：窗口关掉就停事件流，Dock 重新开窗时再连；
  // 关窗后 missed 的解绑会在重新连接或下一次校验时补上。
  app.on("browser-window-created", (_event, window) => {
    ensureEvents();
    window.on("closed", () => {
      if (BrowserWindow.getAllWindows().length === 0) stopEvents();
    });
  });
  startPhaseTimer();
  refreshMcp();

  if (pendingProtocol) {
    const url = pendingProtocol;
    pendingProtocol = null;
    void processProtocolUrl(url);
  }
  broadcast();
}

export function shutdownAccount(): void {
  stopEvents();
  if (validateTimer) {
    clearTimeout(validateTimer);
    validateTimer = null;
  }
  if (phaseTimer) {
    clearInterval(phaseTimer);
    phaseTimer = null;
  }
  transitionWaiters.clear();
}

function startValidateTimer(): void {
  if (validateTimer) {
    clearTimeout(validateTimer);
    validateTimer = null;
  }
  if (!token || stored?.account?.state === 2) return;
  validateTimer = setTimeout(() => {
    validateTimer = null;
    void validateNow().finally(() => startValidateTimer());
  }, VALIDATE_INTERVAL_MS);
}

function startPhaseTimer(): void {
  if (phaseTimer) return;
  lastPhase = view().phase;
  phaseTimer = setInterval(() => {
    const next = view().phase;
    if (next === lastPhase) return;
    lastPhase = next;
    broadcast();
  }, PHASE_TICK_MS);
}

function eventsDeps(): EventsDeps {
  return { baseUrl: apiOrigin(), open: requestStream };
}

/** 已有连接就不重复建；没有会话或已锁定时不建。 */
function ensureEvents(): void {
  const bearer = token;
  if (!bearer || !stored?.session || stored.account?.state === 2) return;
  if (eventsAbort) return;
  const controller = new AbortController();
  eventsAbort = controller;
  void runEvents(bearer, controller);
}

function stopEvents(): void {
  const controller = eventsAbort;
  eventsAbort = null;
  controller?.abort();
}

/** 可被 abort 打断的 sleep；中断后由调用方检查 signal。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * 事件流主循环：断线重连、收到失效码就转场。
 * 连接级鉴权失败（信封里的 2005/2009/2011）与推送事件走同一个转场。
 */
async function runEvents(bearer: string, controller: AbortController): Promise<void> {
  let terminated = false;
  try {
    await runEventLoop({
      signal: controller.signal,
      connect: (onRevoke, onOpen) =>
        subscribeEvents(eventsDeps(), bearer, onRevoke, controller.signal, onOpen),
      onRevoke: async (code) => {
        const kind = accountErrorKind(code);
        if (kind === "disabled" || kind === "expired" || kind === "unbound") {
          terminated = true;
          await handleAccountEnd(code, kind);
        }
      },
      onError: async (error) => {
        if (error instanceof AccountApiError) {
          const kind = accountErrorKind(error.code);
          if (kind === "disabled" || kind === "expired" || kind === "unbound") {
            terminated = true;
            await handleAccountEnd(error.code ?? 0, kind);
            return;
          }
        }
        logApp("warn", "account events failed", { error: messageOf(error) });
      },
      // 已经收到终止事件：即使保存弹窗被取消、本地会话还在，也不再重连。
      // 否则服务端会立刻用 2011 信封响应下一次建连，变成反复弹窗。
      // 下一次启动或 6 小时校验会重新触发转场。
      shouldStop: () => terminated || token !== bearer,
      sleep,
    });
  } finally {
    if (eventsAbort === controller) eventsAbort = null;
  }
}

function pendingExpired(): boolean {
  return !stored?.pending || Date.now() - stored.pending.startedAt > PENDING_TTL_MS;
}

async function openLoginPage(requestId: string): Promise<boolean> {
  try {
    await shell.openExternal(`${appOrigin()}/login?request=${encodeURIComponent(requestId)}`);
    return true;
  } catch (error) {
    logApp("warn", "account open login failed", { error: messageOf(error) });
    return false;
  }
}

export async function beginLogin(): Promise<AccountActionResult> {
  if (!stored) return result(false, null, "generic");
  if (!safeStorage.isEncryptionAvailable()) {
    loginPhase = "error";
    errorCode = null;
    errorKind = "keychain";
    broadcast();
    return result(false, null, "keychain");
  }
  const requestId = randomUUID();
  const startedAt = Date.now();
  stored = withPending(stored, { requestId, startedAt });
  await persist();

  pendingCode = null;
  deviceFull = null;
  errorCode = null;
  errorKind = null;
  attemptsLeft = null;
  loginPhase = "waiting";
  loginStartedAt = startedAt;
  broadcast();

  const opened = await openLoginPage(requestId);
  if (!opened) {
    loginPhase = "error";
    errorKind = "generic";
    broadcast();
    return result(false, null, "generic");
  }
  return result(true, null, null);
}

export async function reopenBrowser(): Promise<AccountActionResult> {
  if (pendingExpired()) return beginLogin();
  const opened = await openLoginPage(stored!.pending!.requestId);
  if (opened) {
    loginPhase = "waiting";
    errorKind = null;
    errorCode = null;
  } else {
    loginPhase = "error";
    errorKind = "generic";
  }
  broadcast();
  return result(opened, null, opened ? null : "generic");
}

function handleLoginError(error: unknown): AccountActionResult {
  if (error instanceof AccountApiError) {
    const kind = accountErrorKind(error.code);
    errorCode = error.code;
    errorKind = kind;
    if (error.code === 2010) {
      const data = error.data as { used?: unknown; limit?: unknown } | null;
      deviceFull = {
        used: typeof data?.used === "number" ? data.used : 3,
        limit: typeof data?.limit === "number" ? data.limit : 3,
      };
      loginPhase = "deviceFull";
    } else if (error.code === 2013) {
      const data = error.data as { attempts_left?: unknown } | null;
      attemptsLeft = typeof data?.attempts_left === "number" ? data.attempts_left : null;
      loginPhase = "waiting";
    } else if (error.code === 2012 || error.code === 2014) {
      deviceFull = null;
      pendingCode = null;
      loginPhase = "expired";
    } else {
      loginPhase = "error";
    }
    broadcast();
    return result(false, error.code, kind);
  }
  loginPhase = "offline";
  errorCode = null;
  errorKind = "offline";
  logApp("warn", "account login failed", { error: messageOf(error), endpoint: apiOrigin() });
  broadcast();
  return result(false, null, "offline");
}

async function acceptExchange(data: ExchangeData): Promise<void> {
  token = data.token;
  const nowSec = Math.floor(Date.now() / 1000);
  // 兑换不返回离线窗口；先给一个临时窗口，紧接着的 validate 会校正
  const provisional = {
    validatedAt: nowSec,
    serverOffset: 0,
    offlineValidUntil: nowSec + 30 * DAY_SECONDS,
    graceUntil: nowSec + 37 * DAY_SECONDS,
  };
  stored = withSession(stored!, {
    expiresAt: data.expiresAt,
    account: { emailMasked: data.account.emailMasked, state: data.account.state },
    session: provisional,
    seat: data.seat,
    device: {
      ...stored!.device,
      id: data.device.id,
      name: data.device.name,
      platform: data.device.platform,
      osVersion: data.device.osVersion,
      clientVersion: data.device.clientVersion,
    },
  });
  pendingCode = null;
  deviceFull = null;
  errorCode = null;
  errorKind = null;
  attemptsLeft = null;
  loginPhase = "idle";
  loginStartedAt = null;
  await persist();
  broadcast();
  refreshMcp();
  openQueued();
  startValidateTimer();
  ensureEvents();
  void validateNow();
}

export async function submitCode(raw: string): Promise<AccountActionResult> {
  const code = raw.replace(/\D/g, "").slice(0, 6);
  if (code.length !== 6) return result(false, 1001, "generic");
  if (pendingExpired()) {
    deviceFull = null;
    pendingCode = null;
    loginPhase = "expired";
    errorCode = 2012;
    errorKind = "codeExpired";
    broadcast();
    return result(false, 2012, "codeExpired");
  }
  const pending = stored!.pending!;
  const device = stored!.device;
  pendingCode = code;
  try {
    const data = await exchange(apiDeps(), {
      requestId: pending.requestId,
      code,
      deviceId: device.id,
      machineKey: stored!.machineKey,
      name: device.name,
      platform: device.platform,
      osVersion: device.osVersion,
      clientVersion: device.clientVersion,
    });
    await acceptExchange(data);
    return result(true, null, null);
  } catch (error) {
    return handleLoginError(error);
  }
}

export async function cancelLogin(): Promise<AccountSnapshot> {
  if (stored?.pending) {
    stored = clearPending(stored);
    await persist();
  }
  pendingCode = null;
  deviceFull = null;
  errorCode = null;
  errorKind = null;
  attemptsLeft = null;
  loginPhase = "idle";
  loginStartedAt = null;
  broadcast();
  return accountSnapshot();
}

/** 设备已满「重新检查」、只读 / 锁定「联网检查」共用。 */
export async function retry(): Promise<AccountActionResult> {
  if (loginPhase === "deviceFull") {
    if (pendingCode && !pendingExpired()) return submitCode(pendingCode);
    pendingCode = null;
    deviceFull = null;
    if (stored?.pending) {
      stored = clearPending(stored);
      await persist();
    }
    loginPhase = "expired";
    errorCode = 2012;
    errorKind = "codeExpired";
    broadcast();
    return result(false, 2012, "codeExpired");
  }
  if (!token) return beginLogin();
  const validated = await validateNow();
  const current = view();
  return result(validated && current.signedIn && current.phase !== "locked", errorCode, errorKind);
}

/**
 * 账号结束态：停用 -> 锁定；过期 / 解绑 -> 清会话回登录门。
 * `ending` 防止校验与事件流同时触发两次转场。
 */
async function handleAccountEnd(
  code: number,
  kind: "disabled" | "expired" | "unbound",
): Promise<void> {
  if (ending) return;
  if ((kind === "expired" || kind === "unbound") && !token) return;
  ending = true;
  try {
    if (kind === "disabled") {
      const ok = await requestTransition("disabled");
      if (!ok || !stored) return;
      stored = {
        ...stored,
        account: stored.account ? { ...stored.account, state: 2 } : null,
      };
      stopEvents();
      if (validateTimer) {
        clearTimeout(validateTimer);
        validateTimer = null;
      }
      await persist();
      broadcast();
      refreshMcp();
      return;
    }

    const ok = await requestTransition(kind);
    if (!ok || !stored) return;
    token = null;
    stored = clearSession(stored);
    await persist();
    loginPhase = "idle";
    errorCode = code;
    errorKind = kind;
    stopEvents();
    if (validateTimer) {
      clearTimeout(validateTimer);
      validateTimer = null;
    }
    broadcast();
    refreshMcp();
  } finally {
    ending = false;
  }
}

export function validateNow(): Promise<boolean> {
  if (validateInFlight) return validateInFlight;
  const bearer = token;
  if (!bearer) return Promise.resolve(false);

  const run = (async (): Promise<boolean> => {
    try {
      const data = await validate(apiDeps(), bearer);
      if (token !== bearer || !stored) return false;
      const serverOffset = data.serverTime - Math.floor(Date.now() / 1000);
      stored = withSession(stored, {
        expiresAt: stored.expiresAt ?? 0,
        account: { emailMasked: data.account.emailMasked, state: data.account.state },
        session: {
          validatedAt: data.session.validatedAt,
          serverOffset,
          offlineValidUntil: data.session.offlineValidUntil,
          graceUntil: data.session.graceUntil,
        },
        seat: data.seat,
        device: {
          ...stored.device,
          id: data.device.id,
          name: data.device.name,
          platform: data.device.platform,
          osVersion: data.device.osVersion,
          clientVersion: data.device.clientVersion,
        },
      });
      errorCode = null;
      errorKind = null;
      await persist();
      broadcast();
      // 从“账号已停用”解锁后也要恢复 6 小时定时校验与 MCP（平时两者已就绪，调用是幂等的）
      startValidateTimer();
      refreshMcp();
      ensureEvents();
      return true;
    } catch (error) {
      if (!(error instanceof AccountApiError)) {
        logApp("warn", "account validate failed", { error: messageOf(error) });
        errorCode = null;
        errorKind = "offline";
        return false;
      }
      const kind = accountErrorKind(error.code);
      if (kind === "disabled" || kind === "expired" || kind === "unbound") {
        await handleAccountEnd(error.code ?? 0, kind);
        return false;
      }
      errorCode = error.code;
      errorKind = kind;
      broadcast();
      return false;
    }
  })();

  validateInFlight = run.finally(() => {
    validateInFlight = null;
  });
  return validateInFlight;
}

export async function logout(): Promise<AccountActionResult> {
  const ok = await requestTransition("logout");
  if (!ok) return result(false, null, null);
  if (token) {
    try {
      await apiLogout(apiDeps(), token);
    } catch (error) {
      logApp("warn", "account logout api failed", { error: messageOf(error) });
    }
  }
  token = null;
  stopEvents();
  if (stored) {
    stored = clearSession(stored);
    await persist();
  }
  pendingCode = null;
  deviceFull = null;
  errorCode = null;
  errorKind = null;
  attemptsLeft = null;
  loginPhase = "idle";
  loginStartedAt = null;
  if (validateTimer) {
    clearTimeout(validateTimer);
    validateTimer = null;
  }
  broadcast();
  refreshMcp();
  return result(true, null, null);
}

export async function openAccountCenter(): Promise<void> {
  await shell.openExternal(`${appOrigin()}/account`);
}

export async function openDeviceManager(): Promise<void> {
  await shell.openExternal(`${appOrigin()}/account/devices`);
}

/** 隐私政策：开发环境打开本机官网，打包版打开 sqraft.design。 */
export async function openPrivacyPage(): Promise<void> {
  await shell.openExternal(`${appOrigin()}/privacy`);
}

/** 更新清单也走账号模块的 API 基址；更新器只需要 URL。 */
export function accountApiBaseUrl(): string {
  return apiOrigin();
}

/** 更新器拉清单用（不带登录）。 */
export function fetchLatestManifest(): Promise<unknown | null> {
  return latest(apiDeps());
}

/** 深链：ready 前收到的事件先缓存。 */
export function handleProtocolUrl(raw: string): void {
  if (!loaded) {
    pendingProtocol = raw;
    return;
  }
  void processProtocolUrl(raw);
}

async function processProtocolUrl(raw: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "sqraft:" || url.hostname !== "auth") return;
  const requestId = url.searchParams.get("request");
  const code = url.searchParams.get("code");
  if (!requestId || !code) {
    loginPhase = "error";
    errorCode = 2012;
    errorKind = "codeExpired";
    broadcast();
    return;
  }
  if (!stored?.pending || stored.pending.requestId !== requestId) {
    deviceFull = null;
    pendingCode = null;
    loginPhase = "expired";
    errorCode = 2012;
    errorKind = "codeExpired";
    broadcast();
    return;
  }
  await submitCode(code);
}

function requestTransition(reason: AccountEndReason): Promise<boolean> {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window || window.isDestroyed()) return Promise.resolve(true);
  const id = ++transitionSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      transitionWaiters.delete(id);
      // 保存 / 取消弹窗可能由用户停留很久：超时按“用户未同意”处理，不清会话、不丢数据
      logApp("warn", "account transition timeout", { reason });
      resolve(false);
    }, TRANSITION_TIMEOUT_MS);
    transitionWaiters.set(id, (ok) => {
      clearTimeout(timer);
      transitionWaiters.delete(id);
      resolve(ok);
    });
    window.webContents.send(CHANNELS.accountTransition, { id, reason } satisfies AccountTransitionRequest);
  });
}

export function registerAccountChannels(): void {
  ipcMain.handle(CHANNELS.accountState, () => accountSnapshot());
  ipcMain.handle(CHANNELS.accountLoginBegin, () => beginLogin());
  ipcMain.handle(CHANNELS.accountLoginReopen, () => reopenBrowser());
  ipcMain.handle(CHANNELS.accountLoginCode, (_event, code: unknown) => submitCode(String(code ?? "")));
  ipcMain.handle(CHANNELS.accountLoginCancel, () => cancelLogin());
  ipcMain.handle(CHANNELS.accountRetry, () => retry());
  ipcMain.handle(CHANNELS.accountLogout, () => logout());
  ipcMain.handle(CHANNELS.accountOpenCenter, () => openAccountCenter());
  ipcMain.handle(CHANNELS.accountOpenDevices, () => openDeviceManager());
  ipcMain.handle(CHANNELS.accountOpenPrivacy, () => openPrivacyPage());
  ipcMain.on(CHANNELS.accountTransitionResult, (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return;
    const { id, ok } = payload as { id?: unknown; ok?: unknown };
    if (typeof id !== "number") return;
    transitionWaiters.get(id)?.(ok === true);
  });
}
