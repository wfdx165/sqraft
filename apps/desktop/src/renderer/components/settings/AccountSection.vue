<script setup lang="ts">
/** 「账号」分类：只读摘要 + 官网入口 + 退出登录；不做设备列表与改密。 */
import { computed } from "vue";
import { accountUi, logoutAccount, openDeviceManager, retryAccount } from "../../account";
import { locale, t } from "../../i18n";
import { showToast } from "../../toast";
import type { MessageKey } from "../../../shared/i18n";

const view = computed(() => accountUi.view);

const statusKey = computed<MessageKey>(() => {
  switch (view.value.phase) {
    case "grace":
      return "account.status.grace";
    case "readOnly":
      return "account.status.readOnly";
    case "locked":
      return "account.status.locked";
    default:
      return "account.status.ok";
  }
});

function dateOf(seconds: number | null): string {
  if (!seconds) return "—";
  try {
    return new Date(seconds * 1000).toLocaleDateString(locale.value);
  } catch {
    return "—";
  }
}

async function check(): Promise<void> {
  const result = await retryAccount();
  showToast(t(result.ok ? "account.toast.checkOk" : "account.toast.checkFailed"));
}

async function signOut(): Promise<void> {
  const result = await logoutAccount();
  if (result.ok) return;
  showToast(t(result.error === null ? "account.toast.logoutCanceled" : "account.toast.checkFailed"));
}
</script>

<template>
  <section class="account">
    <template v-if="view.signedIn">
      <div class="row">
        <span class="label">{{ t("account.settings.signedInAs", { email: view.emailMasked ?? "" }) }}</span>
        <span class="status">{{ t(statusKey) }}</span>
      </div>
      <div class="row">
        <span class="label">{{ t("account.settings.devices", { used: view.seat?.used ?? 0, limit: view.seat?.limit ?? 3 }) }}</span>
      </div>
      <div class="row">
        <span class="label">{{ t("account.settings.expires", { date: dateOf(view.expiresAt) }) }}</span>
      </div>
      <div class="row">
        <span class="label">{{ t("account.settings.offline", { date: dateOf(view.graceUntil) }) }}</span>
      </div>
      <div class="actions">
        <button class="btn" @click="openDeviceManager">{{ t("account.settings.manage") }}</button>
        <button class="btn" @click="check">{{ t("account.settings.check") }}</button>
        <button class="btn danger" @click="signOut">{{ t("account.settings.logout") }}</button>
      </div>
    </template>
    <template v-else>
      <p class="hint">{{ t("account.settings.signedOut") }}</p>
    </template>
  </section>
</template>

<style scoped>
.account {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--hairline);
  border-radius: 8px;
  background: var(--surface);
}

.label {
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: none;
  font-size: 11.5px;
  color: var(--text);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.btn {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.btn:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.btn.danger {
  color: var(--danger, #c0392b);
  border-color: var(--danger-line, rgba(192, 57, 43, 0.28));
}

.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
}
</style>
