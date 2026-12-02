<script setup lang="ts">
/**
 * 「网络」分类：代理模式（跟随系统 / 直连 / 手动）、可选认证与"测试连接"（ADR-0050）。
 *
 * 模式切换即保存；手动地址、绕过列表与凭据走「保存」按钮——文本字段半截值
 * 不该被当成配置落盘。测试连接与更新器打同一个地址，测通了更新才真的通。
 */
import { computed, onMounted, ref } from "vue";
import type { NetworkEffective, NetworkState, NetworkTestResult, ProxyMode, SystemProxyInfo } from "../../../shared/ipc";
import { networkErrorKey } from "../../../shared/network";
import { t } from "../../i18n";
import { showToast } from "../../toast";

const MODES: readonly ProxyMode[] = ["system", "direct", "manual"];

const MODE_KEYS = {
  system: "network.mode.system",
  direct: "network.mode.direct",
  manual: "network.mode.manual",
} as const;

const HINT_KEYS = {
  system: "network.mode.systemHint",
  direct: "network.mode.directHint",
  manual: "network.mode.manualHint",
} as const;

const state = ref<NetworkState | null>(null);
const mode = ref<ProxyMode>("system");
const url = ref("");
const bypass = ref("");
const username = ref("");
const password = ref("");
const busy = ref(false);
const testing = ref(false);
const testResult = ref<NetworkTestResult | null>(null);
const loadFailed = ref(false);

function applyState(next: NetworkState): void {
  state.value = next;
  mode.value = next.prefs.mode;
  url.value = next.prefs.url ?? "";
  bypass.value = next.prefs.bypass.join(", ");
  username.value = next.prefs.username ?? "";
  password.value = "";
}

onMounted(async () => {
  try {
    applyState(await window.sqraft.network.state());
  } catch {
    loadFailed.value = true;
  }
});

const socksWithAuth = computed(
  () => mode.value === "manual" && /^socks5:\/\//i.test(url.value.trim()) && username.value.trim() !== "",
);

const modeHint = computed(() => t(HINT_KEYS[mode.value]));

const passwordPlaceholder = computed(() =>
  state.value?.prefs.hasPassword ? t("network.passwordSaved") : "••••••",
);

function bypassList(): string[] {
  return bypass.value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function effectiveText(info: NetworkEffective): string {
  switch (info.source) {
    case "direct":
      return t("network.effective.direct");
    case "manual":
      return t("network.effective.manual", { url: info.display ?? "" });
    case "env":
      return t("network.effective.env", { variable: info.envVariable ?? "", url: info.display ?? "" });
    default:
      return t("network.effective.system");
  }
}

function systemText(info: SystemProxyInfo): string {
  switch (info.status) {
    case "set":
      return t("network.system.set", { url: info.url ?? "" });
    case "pac":
      return t("network.system.pac", { url: info.pacUrl ?? "" });
    case "auto":
      return t("network.system.auto");
    case "none":
      return t("network.system.none");
    default:
      return t("network.system.unknown");
  }
}

const testText = computed(() => {
  const result = testResult.value;
  if (!result) return "";
  if (result.status !== null) {
    return t(result.ok ? "network.testOk" : "network.testHttp", { status: result.status, ms: result.ms });
  }
  // 失败：先给一句归一后的原因（代理 / 认证 / DNS …），再附原文；"other" 不重复前缀
  const reason = result.kind && result.kind !== "other" ? t(networkErrorKey(result.kind)) : "";
  const detail = t("network.testFailed", { error: result.error ?? "" });
  return reason ? `${reason} — ${detail}` : detail;
});

async function save(quiet = false): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  try {
    const result = await window.sqraft.network.set({
      mode: mode.value,
      url: mode.value === "manual" ? url.value : null,
      bypass: bypassList(),
      username: username.value,
      // 空串 = 不修改已保存的密码；清空走 clearSavedPassword()
      password: password.value,
    });
    if (!result.ok || !result.state) {
      showToast(result.error ?? t("network.saveFailed"), "error");
      return false;
    }
    applyState(result.state);
    if (!quiet) showToast(t("network.saved"));
    return true;
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
    return false;
  } finally {
    busy.value = false;
  }
}

async function chooseMode(next: ProxyMode): Promise<void> {
  if (busy.value || mode.value === next) return;
  mode.value = next;
  // 手动模式要先填地址，等用户点「保存」
  if (next === "manual") return;
  await save();
}

/** 清空已保存的密码：单独一次保存，立刻生效。 */
async function clearSavedPassword(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await window.sqraft.network.set({
      mode: mode.value,
      url: mode.value === "manual" ? url.value : null,
      bypass: bypassList(),
      username: username.value,
      password: null,
    });
    if (!result.ok || !result.state) {
      showToast(result.error ?? t("network.saveFailed"), "error");
      return;
    }
    applyState(result.state);
    showToast(t("network.saved"));
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  } finally {
    busy.value = false;
  }
}

async function runTest(): Promise<void> {
  if (testing.value) return;
  // 先保存：测的必须是界面上的配置，而不是上一次生效的那份
  const saved = await save(true);
  if (!saved) return;
  testing.value = true;
  testResult.value = null;
  try {
    testResult.value = await window.sqraft.network.test();
  } catch (error) {
    testResult.value = {
      ok: false,
      status: null,
      ms: 0,
      error: error instanceof Error ? error.message : String(error),
      kind: null,
    };
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <div class="network">
    <p class="hint">{{ t("network.hint") }}</p>
    <p v-if="loadFailed" class="warn">{{ t("network.saveFailed") }}</p>

    <section>
      <div class="label"><span>{{ t("network.mode") }}</span></div>
      <div class="options">
        <button
          v-for="value in MODES"
          :key="value"
          class="option"
          :class="{ active: mode === value }"
          :disabled="busy"
          @click="chooseMode(value)"
        >
          <span class="option-label">{{ t(MODE_KEYS[value]) }}</span>
          <span v-if="mode === value" class="check" aria-hidden="true">✓</span>
        </button>
      </div>
      <p class="hint">{{ modeHint }}</p>
    </section>

    <section v-if="mode === 'manual'">
      <div class="label"><span>{{ t("network.url") }}</span></div>
      <input v-model="url" class="input" :placeholder="t('network.urlPlaceholder')" spellcheck="false" />

      <div class="grid">
        <label class="field">
          <span>{{ t("network.username") }}</span>
          <input v-model="username" class="input" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field">
          <span>{{ t("network.password") }}</span>
          <input
            v-model="password"
            class="input"
            type="password"
            :placeholder="passwordPlaceholder"
            autocomplete="off"
          />
        </label>
      </div>
      <p class="hint">{{ t("network.passwordHint") }}</p>
      <p v-if="state?.prefs.passwordUnreadable" class="warn">{{ t("network.passwordUnreadable") }}</p>
      <p v-if="socksWithAuth" class="warn">{{ t("network.socksAuthUnsupported") }}</p>
      <button v-if="state?.prefs.hasPassword" class="action" :disabled="busy" @click="clearSavedPassword">
        {{ t("network.clearPassword") }}
      </button>

      <div class="label spaced"><span>{{ t("network.bypass") }}</span></div>
      <input v-model="bypass" class="input" :placeholder="t('network.bypassPlaceholder')" spellcheck="false" />
      <p class="hint">{{ t("network.bypassHint") }}</p>
    </section>

    <section class="actions">
      <button class="action wide" :disabled="busy" @click="save()">
        {{ busy ? t("network.saving") : t("network.save") }}
      </button>
      <p class="hint inline">
        {{ t("network.effective") }}：{{ state ? effectiveText(state.effective) : "—" }}
      </p>
      <p class="hint inline">{{ t("network.system") }}：{{ state ? systemText(state.system) : "—" }}</p>
    </section>

    <section>
      <div class="label">
        <span>{{ t("network.test") }}</span>
        <button class="action" :disabled="testing" @click="runTest">
          {{ testing ? t("network.testing") : t("network.test") }}
        </button>
      </div>
      <p class="hint">{{ t("network.testHint") }}</p>
      <p v-if="testText" class="result" :class="{ bad: testResult && !testResult.ok }">{{ testText }}</p>
    </section>
  </div>
</template>

<style scoped>
.hint {
  margin: 0 0 16px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}

.hint.inline {
  margin: 8px 0 0;
}

section + section {
  margin-top: 18px;
}

.label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-faint);
  margin-bottom: 6px;
}

.label.spaced {
  margin-top: 16px;
}

.options {
  display: flex;
  gap: 4px;
}

.option {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
  border-radius: 7px;
  padding: 7px 10px;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.option:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.option.active {
  color: var(--text);
  border-color: var(--accent);
  background: var(--tint-4);
}

.option:disabled {
  opacity: 0.5;
  cursor: default;
}

.check {
  color: var(--accent);
  font-size: 12px;
}

.input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--hairline);
  background: var(--tint-3, transparent);
  color: var(--text);
  border-radius: 6px;
  padding: 6px 8px;
  font-family: inherit;
  font-size: 12px;
}

.input:focus {
  outline: none;
  border-color: var(--accent);
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-faint);
}

.action {
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
  border-radius: 6px;
  padding: 3px 9px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.action:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.action:disabled {
  opacity: 0.5;
  cursor: default;
}

.action.wide {
  width: 100%;
  padding: 6px 9px;
}

.actions {
  margin-top: 18px;
}

.result {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-dim);
  word-break: break-word;
}

.result.bad {
  color: var(--danger, #b3412f);
}

.warn {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--danger, #b3412f);
}
</style>
