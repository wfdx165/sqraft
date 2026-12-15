/**
 * 渲染层的账号镜像（纯 UI）。
 *
 * 真源在主进程：这里只缓存 `AccountSnapshot`，动作全部经 `window.sqraft.account`。
 * 令牌、deviceId、requestId、6 位码都不在这里出现。
 */
import { computed, reactive } from "vue";
import type {
  AccountActionResult,
  AccountSnapshot,
  AccountView,
  AccountTransitionRequest,
  LoginView,
} from "../shared/ipc";

const EMPTY_VIEW: AccountView = {
  signedIn: false,
  emailMasked: null,
  state: "active",
  phase: "ok",
  readOnly: false,
  seat: null,
  expiresAt: null,
  offlineValidUntil: null,
  graceUntil: null,
  daysLeft: null,
  deviceName: null,
};

const EMPTY_LOGIN: LoginView = {
  phase: "idle",
  startedAt: null,
  deviceFull: null,
  errorCode: null,
  errorKind: null,
  attemptsLeft: null,
};

export const accountUi = reactive({
  loaded: false,
  view: { ...EMPTY_VIEW },
  login: { ...EMPTY_LOGIN },
});

export function applyAccountSnapshot(snapshot: AccountSnapshot): void {
  accountUi.view = snapshot.view;
  accountUi.login = snapshot.login;
  accountUi.loaded = true;
}

export const accountSignedIn = computed(() => accountUi.view.signedIn);
export const accountReadOnly = computed(() => accountUi.view.readOnly);
export const accountLocked = computed(() => accountUi.view.phase === "locked");
export const accountGate = computed(() => !accountUi.view.signedIn || accountLocked.value);
/** 可以使用应用（打开/查看/演示）：已登录且未锁定。 */
export const accountCanUse = computed(() => accountSignedIn.value && !accountLocked.value);
/** 可以修改文档：已登录、未锁定且不在只读态。 */
export const accountCanEdit = computed(() => accountCanUse.value && !accountReadOnly.value);

let dispose: (() => void) | null = null;

/** 挂载时订阅；HMR 会重跑模块，先摘旧监听。 */
export function installAccount(): () => void {
  dispose?.();
  const off = window.sqraft.account.onChanged(applyAccountSnapshot);
  dispose = () => {
    off();
    dispose = null;
  };
  void window.sqraft.account.state().then(applyAccountSnapshot).catch(() => undefined);
  return dispose;
}

function applyResult(result: AccountActionResult): AccountActionResult {
  applyAccountSnapshot(result.snapshot);
  return result;
}

export async function beginLogin(): Promise<AccountActionResult> {
  return applyResult(await window.sqraft.account.beginLogin());
}

export async function reopenBrowser(): Promise<AccountActionResult> {
  return applyResult(await window.sqraft.account.reopenBrowser());
}

export async function submitCode(code: string): Promise<AccountActionResult> {
  return applyResult(await window.sqraft.account.submitCode(code));
}

export async function cancelLogin(): Promise<void> {
  applyAccountSnapshot(await window.sqraft.account.cancelLogin());
}

export async function retryAccount(): Promise<AccountActionResult> {
  return applyResult(await window.sqraft.account.retry());
}

export async function logoutAccount(): Promise<AccountActionResult> {
  return applyResult(await window.sqraft.account.logout());
}

export async function openAccountCenter(): Promise<void> {
  await window.sqraft.account.openCenter();
}

export async function openDeviceManager(): Promise<void> {
  await window.sqraft.account.openDevices();
}

export async function openPrivacy(): Promise<void> {
  await window.sqraft.account.openPrivacy();
}

/**
 * 主进程要求先保存 / 关闭文档：渲染层处理后回执。
 * 返回 true 表示可以继续切换账号状态。
 */
export function installAccountTransitions(
  handler: (reason: AccountTransitionRequest["reason"]) => Promise<boolean>,
): () => void {
  return window.sqraft.account.onTransition(async (request) => {
    let ok = false;
    try {
      ok = await handler(request.reason);
    } catch {
      ok = false;
    }
    window.sqraft.account.finishTransition(request.id, ok);
  });
}
