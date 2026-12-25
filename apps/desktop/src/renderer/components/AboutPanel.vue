<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { AppInfo } from "../../shared/ipc";
import {
  checkForUpdates,
  downloadUpdate,
  restartToUpdate,
  updateAvailable,
  updateIncompatible,
  updateReady,
  updateStatusText,
  updateUi,
} from "../update";
import { t } from "../i18n";
import { openSettings } from "../settings";

const emit = defineEmits<{ close: [] }>();
const info = ref<AppInfo | null>(null);

const busy = computed(() => updateUi.phase === "checking" || updateUi.phase === "waiting" || updateUi.phase === "downloading");

/** 已就绪时这个按钮变成"重启更新"：用户在这里点也不必去找工具栏胶囊。 */
function onUpdateAction(): void {
  if (updateReady.value) restartToUpdate();
  else if (updateAvailable.value || updateIncompatible.value) void downloadUpdate();
  else void checkForUpdates(true);
}

onMounted(async () => {
  info.value = await window.sqraft.app.info();
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") emit("close");
}

/** 许可文本随包分发在 Resources/licenses/，这里只负责把目录打开给用户。 */
function openLicenses(): void {
  void window.sqraft.app.showLicenses();
}

/** 更新失败且像是代理问题时，直接送到「设置 → 网络」。 */
function openNetworkSettings(): void {
  emit("close");
  openSettings("network");
}
</script>

<template>
  <div class="overlay" @click.self="$emit('close')">
    <div class="panel glass">
      <header>
        <h2>{{ t("about.title") }}</h2>
        <button class="icon" :title="t('common.close')" @click="$emit('close')">✕</button>
      </header>

      <div class="brand">
        <span class="mark">S</span>
        <div>
          <p class="name">Sqraft</p>
          <p class="version">{{ t("about.version", { version: info?.version ?? "—" }) }}</p>
        </div>
      </div>

      <section>
        <div class="label">
          <span>{{ t("about.updates") }}</span>
          <button class="copy" :disabled="busy" @click="onUpdateAction">
            {{
              updateReady
                ? t("about.restart")
                : updateIncompatible
                  ? t("update.viewReleases")
                  : updateAvailable
                    ? t("update.download")
                    : busy
                      ? updateUi.phase === "waiting"
                        ? t("about.waiting")
                        : t("about.checking")
                      : t("about.check")
            }}
          </button>
        </div>
        <p class="foot">{{ updateStatusText() }}</p>
        <p v-if="updateUi.phase === 'error' && updateUi.proxyHint" class="foot proxy">
          <span>{{ t("update.proxyHint") }}</span>
          <button class="copy" @click="openNetworkSettings">{{ t("update.openNetwork") }}</button>
        </p>
        <p v-if="(updateReady || updateAvailable || updateIncompatible) && updateUi.notes" class="notes">
          {{ updateUi.notes }}
        </p>
      </section>

      <section>
        <div class="label">
          <span>{{ t("about.licenses") }}</span>
          <button class="copy" @click="openLicenses">{{ t("about.openLicenses") }}</button>
        </div>
        <p class="foot">{{ t("about.licensesFoot") }}</p>
      </section>

      <p class="foot">{{ t("about.foot") }}</p>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: absolute;
  inset: 0;
  z-index: 110;
  display: grid;
  place-items: center;
  background: var(--mask);
  backdrop-filter: blur(2px);
}

.panel {
  width: min(460px, calc(100vw - 48px));
  padding: 22px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--hairline);
  background: var(--glass-strong);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.icon {
  border: none;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  font-size: 13px;
  padding: 4px 6px;
  border-radius: 6px;
}

.icon:hover {
  background: var(--tint-5);
  color: var(--text);
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.mark {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  background: var(--accent);
  color: #fff;
  font-size: 20px;
  font-weight: 600;
}

.name {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.version {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-dim);
}

.label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-faint);
  margin-bottom: 6px;
}

.copy {
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.copy:hover {
  color: var(--text);
  border-color: var(--hairline-strong);
}

.copy:disabled {
  opacity: 0.45;
  cursor: default;
}

.notes {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--tint-4);
  border: 1px solid var(--hairline);
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-dim);
  white-space: pre-wrap;
  max-height: 120px;
  overflow: auto;
}

.foot {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}

.foot.proxy {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
}
</style>
