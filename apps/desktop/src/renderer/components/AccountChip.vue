<script setup lang="ts">
/** 顶栏账号 chip：脱敏邮箱 + 状态点；菜单里只放入口，不做设备列表。 */
import { computed } from "vue";
import { accountUi, logoutAccount, openDeviceManager, retryAccount } from "../account";
import { openContextMenu, type ContextMenuItem } from "../context-menu";
import { t } from "../i18n";
import { showToast } from "../toast";

const view = computed(() => accountUi.view);

const statusKey = computed(() => {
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

const tone = computed(() => {
  switch (view.value.phase) {
    case "grace":
      return "warn";
    case "readOnly":
    case "locked":
      return "danger";
    default:
      return "ok";
  }
});

async function check(): Promise<void> {
  const result = await retryAccount();
  if (result.ok) showToast(t("account.toast.checkOk"));
  else showToast(t("account.toast.checkFailed"));
}

async function signOut(): Promise<void> {
  const result = await logoutAccount();
  if (result.ok) return;
  if (result.error === null) showToast(t("account.toast.logoutCanceled"));
  else showToast(t("account.toast.checkFailed"));
}

function openMenu(event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const items: ContextMenuItem[] = [
    { label: t(statusKey.value), disabled: true },
    {
      label: view.value.seat
        ? t("account.chip.devices", { used: view.value.seat.used, limit: view.value.seat.limit })
        : t("account.chip.account"),
      disabled: true,
    },
    { label: t("account.chip.manage"), separator: true, run: () => void openDeviceManager() },
    { label: t("account.chip.check"), run: () => void check() },
    { label: t("account.chip.logout"), danger: true, run: () => void signOut() },
  ];
  openContextMenu({ x: rect.right - 220, y: rect.bottom + 6 }, items);
}
</script>

<template>
  <button class="chip account" :title="view.emailMasked ?? t('account.chip.account')" @click="openMenu">
    <span class="dot" :class="tone" />
    <span class="email">{{ view.emailMasked ?? t("account.chip.account") }}</span>
  </button>
</template>

<style scoped>
.chip.account {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 9px;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-dim);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  flex: none;
  max-width: 150px;
}

.chip.account:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.email {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
}

.dot.ok {
  background: var(--success, #2f9e63);
}

.dot.warn {
  background: var(--warning, #d99a1e);
}

.dot.danger {
  background: var(--danger, #c0392b);
}
</style>
