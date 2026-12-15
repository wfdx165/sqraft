<script setup lang="ts">
/**
 * 登录门 / 设备已满 / 锁定页：同窗口整页接管，不渲染工作台。
 * 文案与状态全部来自主进程的 `AccountSnapshot`；这里不判断令牌。
 *
 * 视觉：浅色画布背景 + 居中单卡片；图标与隐私链接固定，状态只替换卡片内容。
 */
import { computed, nextTick, ref, watch } from "vue";
import {
  accountUi,
  beginLogin,
  cancelLogin,
  openDeviceManager,
  openPrivacy,
  reopenBrowser,
  retryAccount,
  submitCode,
} from "../account";
import { t } from "../i18n";
import { showToast } from "../toast";
import appIcon from "../brand/app-icon.png";
import type { AccountErrorKind } from "../../shared/ipc";
import type { MessageKey } from "../../shared/i18n";

const isMac = window.sqraft.platform === "darwin";
const CELLS = [0, 1, 2, 3, 4, 5] as const;
const code = ref("");
const busy = ref(false);
const codeEl = ref<HTMLInputElement | null>(null);
const codeFocused = ref(false);

const locked = computed(() => accountUi.view.phase === "locked");
const deviceFull = computed(() => accountUi.login.deviceFull);
const waiting = computed(() => accountUi.login.phase === "waiting");
const expired = computed(() => accountUi.login.phase === "expired");
const offline = computed(() => accountUi.login.phase === "offline");
const failed = computed(() => accountUi.login.phase === "error");

type GateState = "locked" | "deviceFull" | "waiting" | "expired" | "offline" | "failed" | "idle";

const state = computed<GateState>(() => {
  if (locked.value) return "locked";
  if (accountUi.login.phase === "deviceFull") return "deviceFull";
  if (waiting.value) return "waiting";
  if (expired.value) return "expired";
  if (offline.value) return "offline";
  if (failed.value) return "failed";
  return "idle";
});

const ERROR_KEYS: Record<AccountErrorKind, MessageKey> = {
  generic: "account.error.generic",
  rateLimited: "account.error.rateLimited",
  disabled: "account.error.disabled",
  expired: "account.error.expired",
  deviceFull: "account.error.deviceFull",
  unbound: "account.error.unbound",
  codeExpired: "account.error.codeExpired",
  codeWrong: "account.error.codeWrong",
  server: "account.error.server",
  offline: "account.error.offline",
  keychain: "account.error.keychain",
};

const errorText = computed(() => {
  const kind = accountUi.login.errorKind;
  if (!kind) return "";
  return t(ERROR_KEYS[kind], { n: accountUi.login.attemptsLeft ?? 0 });
});

const activeIndex = computed(() => Math.min(code.value.length, CELLS.length - 1));

function focusCode(): void {
  void nextTick(() => codeEl.value?.focus());
}

async function run(task: () => Promise<unknown>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await task();
  } finally {
    busy.value = false;
  }
}

function start(): void {
  void run(beginLogin);
}

function reopen(): void {
  void run(reopenBrowser);
}

function restart(): void {
  code.value = "";
  void run(beginLogin);
}

function cancel(): void {
  code.value = "";
  void run(cancelLogin);
}

function check(): void {
  void run(async () => {
    const result = await retryAccount();
    if (!result.ok) showToast(t("account.toast.checkFailed"));
  });
}

function manage(): void {
  void openDeviceManager();
}

function submit(): void {
  const value = code.value.replace(/\D/g, "").slice(0, 6);
  if (value.length !== 6) return;
  void run(async () => {
    await submitCode(value);
    code.value = "";
    focusCode();
  });
}

watch(code, (value) => {
  const digits = value.replace(/\D/g, "").slice(0, 6);
  if (digits !== value) code.value = digits;
  if (digits.length === 6) submit();
});

// 进入等待态就把焦点放到返回码输入框（应用重启后恢复 waiting 时也适用）。
watch(
  waiting,
  (value) => {
    if (value) focusCode();
    else codeFocused.value = false;
  },
  { immediate: true },
);
</script>

<template>
  <div class="gate" :class="{ mac: isMac }">
    <div class="backdrop" aria-hidden="true">
      <span class="glow glow-a" />
      <span class="glow glow-b" />
      <span class="frame frame-a" />
      <span class="frame frame-b" />
      <span class="frame frame-c" />
    </div>

    <header class="wordmark">
      <img class="wordmark-icon" :src="appIcon" alt="" draggable="false" />
      <span class="wordmark-text">Sqraft</span>
    </header>

    <main class="stage">
      <section class="card" :aria-label="t('account.title')">
        <img class="app-icon" :src="appIcon" alt="" draggable="false" />

        <div :key="state" class="state">
          <template v-if="state === 'locked'">
            <h1>{{ t("account.locked.title") }}</h1>
            <p class="body">{{ t("account.locked.body") }}</p>
            <p class="hint subtle">{{ t("account.locked.support") }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="check">{{ t("account.locked.check") }}</button>
            </div>
          </template>

          <template v-else-if="state === 'deviceFull'">
            <h1>{{ t("account.error.deviceFull") }}</h1>
            <p class="body">
              {{ t("account.deviceFull.body", { used: deviceFull?.used ?? 3, limit: deviceFull?.limit ?? 3 }) }}
            </p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="manage">{{ t("account.deviceFull.manage") }}</button>
            </div>
            <div class="text-actions">
              <button class="link" :disabled="busy" @click="check">{{ t("account.deviceFull.check") }}</button>
              <span class="sep" aria-hidden="true">·</span>
              <button class="link" :disabled="busy" @click="cancel">{{ t("account.deviceFull.exit") }}</button>
            </div>
          </template>

          <template v-else-if="state === 'waiting'">
            <h1>{{ t("account.title") }}</h1>
            <p class="status">
              <span class="pulse" aria-hidden="true" />
              {{ t("account.waiting") }}
            </p>
            <p class="hint">{{ t("account.waitingHint") }}</p>
            <div class="code-field" :class="{ 'has-error': Boolean(errorText) }" @click="focusCode">
              <div class="code-cells" aria-hidden="true">
                <span
                  v-for="index in CELLS"
                  :key="index"
                  class="code-cell"
                  :class="{
                    filled: index < code.length,
                    active: codeFocused && index === activeIndex,
                  }"
                >{{ code[index] ?? "" }}</span>
              </div>
              <input
                ref="codeEl"
                v-model="code"
                class="code-input"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="6"
                :aria-label="t('account.codeTitle')"
                @focus="codeFocused = true"
                @blur="codeFocused = false"
                @keydown.enter.prevent="submit"
              />
            </div>
            <p v-if="errorText" class="error" role="alert">{{ errorText }}</p>
            <div class="text-actions">
              <button class="link" :disabled="busy" @click="reopen">{{ t("account.reopen") }}</button>
              <span class="sep" aria-hidden="true">·</span>
              <button class="link" :disabled="busy" @click="cancel">{{ t("account.cancel") }}</button>
            </div>
          </template>

          <template v-else-if="state === 'expired'">
            <h1>{{ t("account.title") }}</h1>
            <p class="error">{{ t("account.expired") }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="restart">{{ t("account.restart") }}</button>
            </div>
          </template>

          <template v-else-if="state === 'offline'">
            <h1>{{ t("account.title") }}</h1>
            <p class="error">{{ t("account.offline") }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="start">{{ t("account.retry") }}</button>
            </div>
          </template>

          <template v-else-if="state === 'failed'">
            <h1>{{ t("account.title") }}</h1>
            <p v-if="errorText" class="error">{{ errorText }}</p>
            <p v-else class="error">{{ t("account.error.generic") }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="restart">{{ t("account.restart") }}</button>
            </div>
          </template>

          <template v-else>
            <h1>{{ t("account.title") }}</h1>
            <p v-if="errorText" class="error">{{ errorText }}</p>
            <p v-else class="hint">{{ t("account.signInHint") }}</p>
            <div class="actions">
              <button class="primary" :disabled="busy" @click="start">{{ t("account.signIn") }}</button>
            </div>
            <p class="assurance">
              <span>{{ t("account.brand.local") }}</span>
              <span class="sep" aria-hidden="true">·</span>
              <span>{{ t("account.brand.devices") }}</span>
            </p>
          </template>
        </div>

        <footer class="card-foot">
          <button class="link foot-link" @click="openPrivacy">{{ t("account.help.privacy") }}</button>
        </footer>
      </section>
    </main>
  </div>
</template>

<style scoped>
.gate {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-rows: 1fr;
  overflow: hidden;
  background: var(--bg);
  -webkit-app-region: drag;
  user-select: none;
}

/* ---------- 背景：浅色设计画布，轻微虚化 ---------- */
.backdrop {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.backdrop::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgba(15, 23, 42, 0.075) 1px, transparent 1.4px);
  background-size: 22px 22px;
  -webkit-mask-image: radial-gradient(ellipse 72% 68% at 50% 48%, #000 12%, transparent 78%);
  mask-image: radial-gradient(ellipse 72% 68% at 50% 48%, #000 12%, transparent 78%);
  opacity: 0.9;
}

.glow {
  position: absolute;
  border-radius: 50%;
  filter: blur(10px);
}

.glow-a {
  width: 620px;
  height: 480px;
  top: -140px;
  left: -120px;
  background: radial-gradient(circle, rgba(99, 102, 241, 0.14), transparent 68%);
}

.glow-b {
  width: 680px;
  height: 520px;
  right: -180px;
  bottom: -180px;
  background: radial-gradient(circle, rgba(79, 70, 229, 0.11), transparent 68%);
}

.frame {
  position: absolute;
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.58);
  border: 1px solid rgba(255, 255, 255, 0.85);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.05);
  filter: blur(3px);
}

.frame-a {
  width: 300px;
  height: 196px;
  top: 15%;
  left: 9%;
  transform: rotate(-6deg);
}

.frame-b {
  width: 260px;
  height: 168px;
  top: 19%;
  right: 10%;
  transform: rotate(5deg);
  filter: blur(4px);
}

.frame-c {
  width: 380px;
  height: 230px;
  bottom: -9%;
  left: 39%;
  transform: rotate(-2deg);
  filter: blur(6px);
  opacity: 0.55;
}

/* ---------- 左上角字标（与 mac 红绿灯错开） ---------- */
.wordmark {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 16px;
  color: var(--text-dim);
  font-size: 12px;
  font-weight: 550;
  letter-spacing: -0.005em;
  pointer-events: none;
}

.gate.mac .wordmark {
  padding-left: 80px;
}

.wordmark-icon {
  width: 16px;
  height: 16px;
  border-radius: 4px;
  opacity: 0.92;
}

/* ---------- 居中卡片 ---------- */
.stage {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 44px 24px 40px;
  overflow-y: auto;
  -webkit-app-region: no-drag;
}

.card {
  width: min(400px, 100%);
  margin: auto;
  flex: none;
  padding: 34px 32px 0;
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.9);
  background: rgba(255, 255, 255, 0.97);
  box-shadow:
    0 24px 64px rgba(15, 23, 42, 0.12),
    0 4px 16px rgba(15, 23, 42, 0.06),
    0 0 0 1px rgba(15, 23, 42, 0.055);
  -webkit-app-region: no-drag;
}

.app-icon {
  display: block;
  width: 56px;
  height: 56px;
  margin: 0 auto 18px;
  border-radius: 15px;
  box-shadow:
    0 10px 24px rgba(79, 70, 229, 0.22),
    0 1px 3px rgba(15, 23, 42, 0.12);
  pointer-events: none;
  user-select: none;
}

.state {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  animation: state-in var(--dur-fast) var(--ease) both;
}

@keyframes state-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

h1 {
  margin: 0;
  font-size: 19px;
  line-height: 1.35;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--text);
  text-align: center;
}

.body,
.hint {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-dim);
  text-align: center;
  text-wrap: balance;
}

.hint {
  color: var(--text-dim);
}

.hint.subtle {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-faint);
}

.status {
  margin: 10px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-dim);
  text-align: center;
}

.pulse {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.35;
    transform: scale(0.85);
  }
  50% {
    opacity: 1;
    transform: scale(1);
  }
}

.status + .hint {
  margin-top: 6px;
}

.error {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--danger);
  text-align: center;
  text-wrap: balance;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 22px;
}

button {
  font-family: inherit;
  cursor: pointer;
}

.primary {
  width: 100%;
  height: 42px;
  padding: 0 14px;
  border: none;
  border-radius: 11px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 550;
  letter-spacing: 0.005em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.14),
    inset 0 1px 0 rgba(255, 255, 255, 0.16);
  transition:
    background var(--dur-fast) ease,
    transform var(--dur-fast) ease;
}

.primary:hover:not(:disabled) {
  background: #4338ca;
}

.primary:active:not(:disabled) {
  transform: translateY(1px);
}

.primary:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}

.primary:disabled {
  opacity: 0.55;
  cursor: default;
}

.assurance {
  margin: 16px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 11px;
  letter-spacing: 0.01em;
  color: var(--text-faint);
}

.sep {
  font-size: 11px;
  color: var(--text-faint);
  opacity: 0.55;
}

.card-foot {
  margin-top: 22px;
  padding: 13px 0 15px;
  border-top: 1px solid var(--hairline);
  display: flex;
  align-items: center;
  justify-content: center;
}

.link {
  border: none;
  background: transparent;
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--text-dim);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: color var(--dur-fast) ease;
}

.link:hover:not(:disabled) {
  color: var(--text);
}

.link:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}

.link:disabled {
  opacity: 0.5;
  cursor: default;
}

.foot-link {
  color: var(--text-faint);
  font-size: 11.5px;
}

.foot-link:hover:not(:disabled) {
  color: var(--text-dim);
}

.text-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 14px;
}

/* ---------- 6 位返回码：单输入框 + 六个数字格 ---------- */
.code-field {
  position: relative;
  margin-top: 18px;
  border-radius: 12px;
  cursor: text;
}

.code-cells {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}

.code-cell {
  height: 48px;
  display: grid;
  place-items: center;
  border: 1px solid var(--hairline-strong);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  font-family: var(--mono);
  font-size: 21px;
  font-weight: 550;
  line-height: 1;
  user-select: none;
  transition:
    border-color var(--dur-fast) ease,
    box-shadow var(--dur-fast) ease,
    background var(--dur-fast) ease;
}

.code-cell.filled {
  background: var(--tint-35);
}

.code-cell.active {
  border-color: var(--accent);
  background: var(--surface);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.code-field.has-error .code-cell {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--hairline-strong));
}

.code-field.has-error .code-cell.active {
  border-color: var(--danger);
  box-shadow: 0 0 0 3px rgba(214, 69, 69, 0.12);
}

.code-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: transparent;
  caret-color: transparent;
  opacity: 0;
  font-size: 16px;
  cursor: text;
}

@media (max-width: 520px) {
  .stage {
    padding: 28px 16px;
  }

  .card {
    padding: 28px 22px 0;
    border-radius: 18px;
  }

  .code-cells {
    gap: 6px;
  }

  .code-cell {
    height: 44px;
    font-size: 19px;
  }

  .frame {
    display: none;
  }
}

@media (max-height: 640px) {
  .stage {
    padding: 24px 16px;
  }

  .card {
    padding-top: 24px;
  }

  .app-icon {
    width: 46px;
    height: 46px;
    margin-bottom: 12px;
    border-radius: 13px;
  }

  .card-foot {
    margin-top: 16px;
    padding: 11px 0 13px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .state,
  .pulse {
    animation: none;
  }

  .primary,
  .link,
  .code-cell {
    transition: none;
  }
}
</style>
