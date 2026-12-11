<script setup lang="ts">
/**
 * 顶部更新横幅（ADR-0049）：新版本可操作时出现，非模态、不抢焦点。
 *
 * 只在「可重启 / 可下载 / 需要更高系统」三种阶段显示；下载中不打扰。
 * 关闭按版本记住（主进程偏好），同一版本以后启动不再出现，出现更新版本时重新提示。
 */
import { computed } from "vue";
import Icon from "./Icon.vue";
import { t } from "../i18n";
import { dismissUpdateBanner, downloadUpdate, restartToUpdate, updateBanner, updateUi } from "../update";

const message = computed(() => {
  const version = updateUi.latestVersion ?? "";
  switch (updateBanner.value) {
    case "ready":
      return t("update.ready", { version });
    case "available":
      return t("update.available", { version });
    case "incompatible":
      return t("update.incompatible", { version, os: updateUi.minOS ?? "" });
    default:
      return "";
  }
});

const actionLabel = computed(() => {
  if (updateBanner.value === "ready") return t("about.restart");
  if (updateBanner.value === "available") return t("update.download");
  return t("update.viewReleases");
});

function act(): void {
  if (updateBanner.value === "ready") restartToUpdate();
  else void downloadUpdate();
}

function close(): void {
  void dismissUpdateBanner();
}
</script>

<template>
  <div v-if="updateBanner" class="banner glass" role="status" aria-live="polite">
    <span class="icon"><Icon name="update" :size="14" /></span>
    <span class="msg" :title="message">{{ message }}</span>
    <button class="act" :class="{ ghost: updateBanner === 'incompatible' }" @click="act">{{ actionLabel }}</button>
    <button
      class="close"
      :aria-label="t('common.close')"
      v-tip="{ label: t('common.close') }"
      @click="close"
    >
      <Icon name="close" :size="10" />
    </button>
  </div>
</template>

<style scoped>
.banner {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(548px, 100%);
  padding: 8px 8px 8px 12px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  color: var(--text);
  animation: banner-in var(--dur-med) var(--ease);
}

.icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 14%, transparent);
}

.msg {
  flex: 1;
  min-width: 0;
  /* 窄窗口下允许换行：版本号与系统要求不能被截断 */
  overflow-wrap: anywhere;
}

.act {
  flex: none;
  height: 26px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  box-shadow: 0 2px 6px color-mix(in srgb, var(--accent) 28%, transparent);
}

.act:hover {
  background: color-mix(in srgb, var(--accent) 88%, #000);
}

/* 不兼容只是“去看发布页”，用次要按钮，避免诱导 */
.act.ghost {
  background: var(--surface);
  color: var(--text-dim);
  border-color: var(--hairline);
  box-shadow: none;
}

.act.ghost:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.close {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
}

.close:hover {
  background: var(--tint-6);
  color: var(--text);
}

@keyframes banner-in {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
