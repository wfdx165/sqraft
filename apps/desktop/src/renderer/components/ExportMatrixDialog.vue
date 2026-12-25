<script setup lang="ts">
/**
 * 多倍率导出对话框：勾选 PNG 倍率与是否带 SVG，确认后一次渲染并选目录落盘。
 * 设置会由主进程写进偏好，下次打开沿用。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { themeOf } from "@sqraft/core";
import type { ExportSettings } from "../../shared/ipc";
import { t } from "../i18n";
import { docStore, ui } from "../store";
import { exportSelectionMatrix } from "../canvas/export-selection";

const emit = defineEmits<{ close: [] }>();

const SCALES = [1, 2, 4] as const;

const scales = ref<Set<number>>(new Set([1, 2]));
const includeSvg = ref(false);
const busy = ref(false);

onMounted(async () => {
  try {
    const settings = await window.sqraft.file.exportSettings();
    scales.value = new Set(settings.scales.length ? settings.scales : [1, 2]);
    includeSvg.value = settings.includeSvg;
  } catch {
    // 读不到偏好就用默认值，不阻塞导出
  }
  window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => window.removeEventListener("keydown", onKey));

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && !busy.value) emit("close");
}

const canExport = computed(() => !busy.value && scales.value.size > 0);

/**
 * 主题提示（ADR-0042 §9）：对话框不放主题选择器——一次导出多个画板时
 * "一个下拉框选主题"必然和画板覆盖打架。只在结果可能出乎意料时给一行只读说明。
 */
const themeHint = computed(() => {
  void ui.version;
  const previewing = ui.previewTheme !== null;
  const selection = ui.selection.filter((id) => docStore.doc.nodes[id]?.type !== "page");
  const roots = selection.length > 0 ? selection : ui.activePageId ? [ui.activePageId] : [];
  const overridden = roots.filter((id) => {
    const node = docStore.doc.nodes[id];
    return Boolean(node?.themeMode) || (node?.type === "page" && themeOf(docStore.doc, id) !== ui.theme);
  });
  const previewLabel = (): string => {
    const label = ui.theme === "dark" ? t("tokens.themeDark") : t("tokens.themeLight");
    return t("exportMatrix.themeHint", { theme: label });
  };
  if (roots.length === 0) return previewing ? previewLabel() : "";
  // 每个根都固定了自己的主题：预览对他们完全无效，必须说清楚
  if (overridden.length === roots.length) {
    return t("exportMatrix.themePinned", { count: String(roots.length) });
  }
  if (overridden.length > 0) {
    return t("exportMatrix.themeMixed", { count: String(overridden.length) });
  }
  return previewing ? previewLabel() : "";
});

function toggleScale(scale: number): void {
  if (busy.value) return;
  const next = new Set(scales.value);
  if (next.has(scale)) next.delete(scale);
  else next.add(scale);
  scales.value = next;
}

function toggleSvg(): void {
  if (busy.value) return;
  includeSvg.value = !includeSvg.value;
}

async function confirm(): Promise<void> {
  if (!canExport.value) return;
  busy.value = true;
  const settings: ExportSettings = {
    scales: [...scales.value].sort((a, b) => a - b),
    includeSvg: includeSvg.value,
  };
  const result = await exportSelectionMatrix(settings);
  busy.value = false;
  // 失败留在对话框里让用户调整；成功/取消都关掉
  if (result !== "error") emit("close");
}
</script>

<template>
  <div class="overlay" @click.self="!busy && emit('close')">
    <div class="panel glass" role="dialog" aria-modal="true">
      <header>
        <h2>{{ t("exportMatrix.title") }}</h2>
        <button class="icon" :disabled="busy" :title="t('common.close')" @click="emit('close')">✕</button>
      </header>

      <section>
        <div class="label">{{ t("exportMatrix.scales") }}</div>
        <div class="options">
          <button
            v-for="scale in SCALES"
            :key="scale"
            class="option"
            :class="{ active: scales.has(scale) }"
            :disabled="busy"
            @click="toggleScale(scale)"
          >
            <span class="check" aria-hidden="true">{{ scales.has(scale) ? "✓" : "" }}</span>
            <span>PNG {{ scale }}×</span>
          </button>
        </div>
      </section>

      <section>
        <button class="option wide" :class="{ active: includeSvg }" :disabled="busy" @click="toggleSvg">
          <span class="check" aria-hidden="true">{{ includeSvg ? "✓" : "" }}</span>
          <span>{{ t("exportMatrix.includeSvg") }}</span>
        </button>
      </section>

      <p v-if="themeHint" class="hint theme-hint">{{ themeHint }}</p>
      <p class="hint">{{ t("exportMatrix.hint") }}</p>

      <footer>
        <button class="ghost" :disabled="busy" @click="emit('close')">{{ t("common.cancel") }}</button>
        <button class="primary" :disabled="!canExport" @click="confirm">
          {{ busy ? t("exportMatrix.exporting") : t("exportMatrix.export") }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(2px);
}

.panel {
  width: 360px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--hairline-strong);
  background: var(--surface);
  box-shadow: var(--shadow-float);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.icon {
  border: none;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
  font-size: 12px;
}

.icon:disabled,
.option:disabled,
button:disabled {
  opacity: 0.5;
  cursor: default;
}

.label {
  font-size: 11px;
  color: var(--text-faint);
  margin-bottom: 6px;
}

.options {
  display: flex;
  gap: 6px;
}

.option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
  border-radius: 7px;
  padding: 7px 10px;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.option.wide {
  width: 100%;
  text-align: left;
}

.option.active {
  color: var(--text);
  border-color: var(--accent);
  background: var(--tint-4);
}

.check {
  width: 12px;
  color: var(--accent);
  font-size: 11px;
}

.hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}

footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.ghost,
.primary {
  border-radius: 7px;
  padding: 7px 14px;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.ghost {
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
}

.primary {
  border: 1px solid transparent;
  background: var(--accent);
  color: #fff;
}
</style>
