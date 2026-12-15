<script setup lang="ts">
/** 宽限 / 只读横幅：常驻，不提供关闭；只读时给「联网检查」。 */
import { computed } from "vue";
import { accountUi, retryAccount } from "../account";
import { t } from "../i18n";
import { showToast } from "../toast";
import Icon from "./Icon.vue";

const phase = computed(() => accountUi.view.phase);
const show = computed(() => phase.value === "grace" || phase.value === "readOnly");
const message = computed(() =>
  phase.value === "readOnly" ? t("account.banner.readOnly") : t("account.banner.grace"),
);

async function check(): Promise<void> {
  const result = await retryAccount();
  if (result.ok) showToast(t("account.toast.checkOk"));
  else showToast(t("account.toast.checkFailed"));
}
</script>

<template>
  <div v-if="show" class="banner glass" :class="{ danger: phase === 'readOnly' }" role="status" aria-live="polite">
    <span class="icon"><Icon :name="phase === 'readOnly' ? 'eye' : 'update'" :size="14" /></span>
    <span class="msg">{{ message }}</span>
    <button class="act" @click="check">{{ t("account.banner.check") }}</button>
  </div>
</template>

<style scoped>
.banner {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(548px, 100%);
  padding: 8px 12px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  color: var(--text);
}

.banner.danger {
  border: 1px solid var(--danger-line, rgba(192, 57, 43, 0.28));
}

.icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: var(--warning, #d99a1e);
  background: var(--warning-soft, rgba(217, 154, 30, 0.12));
}

.banner.danger .icon {
  color: var(--danger, #c0392b);
  background: var(--danger-soft, rgba(192, 57, 43, 0.1));
}

.msg {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.act {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-dim);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.act:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}
</style>
