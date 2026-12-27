<script setup lang="ts">
/**
 * PPTX 导出对话框：勾选页面、拖拽调整本次导出顺序、选择画布比例。
 * 勾选与页序不写文档、不记忆；每次打开恢复全选 / 文档页序 / 16:9。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { NodeId } from "@sqraft/core";
import type { MessageKey } from "../../shared/i18n";
import { t } from "../i18n";
import { logWarn } from "../log";
import { docStore, ui } from "../store";
import { measureText } from "../text-metrics";
import { exportPptx } from "../canvas/pptx-export-run";
import { canFollowPages, type PptxRatio } from "../canvas/pptx-export";
import {
  defaultPptxExportOptions,
  formatPptxSize,
  IDLE_FONT_PREPARATION,
  mergePptxPreflightFonts,
  normalizePptxRatio,
  pptxDialogPages,
  pptxPreflight,
  reconcilePptxDialog,
  reorderPptxPages,
  selectedPptxPageIds,
  type PptxDialogPage,
  type PptxExportMode,
  type PptxFontPreparationState,
} from "../canvas/pptx-dialog";
import { fontPreparationKey, prepareEmbeddedFonts } from "../canvas/pptx-fonts";
import type { PptxFallbackReason } from "../canvas/pptx-editable-plan";

const emit = defineEmits<{ close: [] }>();

const livePages = computed<PptxDialogPage[]>(() => {
  void ui.version;
  return pptxDialogPages(docStore.doc);
});
const initialIds = livePages.value.map((page) => page.id);
const initialOptions = defaultPptxExportOptions();
const order = ref<NodeId[]>(initialIds);
const selected = ref<Set<NodeId>>(new Set(initialIds));
const ratio = ref<PptxRatio>("16:9");
const mode = ref<PptxExportMode>(initialOptions.mode);
const embedFonts = ref(initialOptions.embedFonts);
const showDetails = ref(false);
const busy = ref(false);
const progress = ref<{ current: number; total: number } | null>(null);
const dragId = ref<NodeId | null>(null);
const dropTargetId = ref<NodeId | null>(null);

const ratioOptions: { value: PptxRatio; labelKey: MessageKey }[] = [
  { value: "16:9", labelKey: "pptxExport.ratio169" },
  { value: "4:3", labelKey: "pptxExport.ratio43" },
  { value: "follow", labelKey: "pptxExport.ratioFollow" },
];

const modeOptions: { value: PptxExportMode; labelKey: MessageKey }[] = [
  { value: "editable", labelKey: "pptxExport.modeEditable" },
  { value: "image", labelKey: "pptxExport.modeImage" },
];

const pageById = computed(() => new Map(livePages.value.map((page) => [page.id, page])));
const orderedPages = computed(() =>
  order.value.map((id) => pageById.value.get(id)).filter((page): page is PptxDialogPage => Boolean(page)),
);
const selectedIds = computed(() => selectedPptxPageIds(order.value, selected.value));
const selectedPages = computed(() => orderedPages.value.filter((page) => selected.value.has(page.id)));
const followAvailable = computed(() => canFollowPages(selectedPages.value));
const canExport = computed(() => !busy.value && selectedIds.value.length > 0);

const preflight = computed(() => {
  void ui.version;
  if (mode.value !== "editable") return null;
  return pptxPreflight({
    doc: docStore.doc,
    pageIds: selectedIds.value,
    ratio: normalizePptxRatio(ratio.value, selectedPages.value),
    theme: ui.theme,
    embedFonts: embedFonts.value,
    measure: measureText,
  });
});

const fontPrep = ref<PptxFontPreparationState>({ ...IDLE_FONT_PREPARATION });
let fontPrepTimer: ReturnType<typeof setTimeout> | null = null;
let fontPrepGeneration = 0;

const fontView = computed(() => mergePptxPreflightFonts(preflight.value, fontPrep.value, embedFonts.value));
const preflightFontsCount = computed(() => fontView.value.fontFallbackFamilies.length);
const preflightEmpty = computed(
  () =>
    !preflight.value ||
    (preflight.value.fallbackEntries.length === 0 && fontView.value.fontFallbackFamilies.length === 0),
);
const toEmbedFamilies = computed(() => fontView.value.fontsToEmbed);

function scheduleFontPreparation(): void {
  if (mode.value !== "editable" || !embedFonts.value || !preflight.value) {
    if (fontPrepTimer) {
      clearTimeout(fontPrepTimer);
      fontPrepTimer = null;
    }
    fontPrepGeneration += 1;
    fontPrep.value = { ...IDLE_FONT_PREPARATION };
    return;
  }
  const doc = docStore.doc;
  const plan = preflight.value.plan;
  const key = fontPreparationKey(doc, plan);
  if (fontPrep.value.key === key && fontPrep.value.status !== "idle") return;
  if (fontPrepTimer) {
    clearTimeout(fontPrepTimer);
    fontPrepTimer = null;
  }
  const generation = ++fontPrepGeneration;
  fontPrep.value = { ...IDLE_FONT_PREPARATION, status: "checking", key };
  fontPrepTimer = setTimeout(() => {
    fontPrepTimer = null;
    prepareEmbeddedFonts(doc, plan)
      .then((resolution) => {
        if (generation !== fontPrepGeneration) return;
        fontPrep.value = {
          status: "ready",
          key,
          failedFamilies: resolution.failedFamilies,
          embeddedFamilies: resolution.embeddedFamilies,
          embeddedBytes: resolution.embeddedBytes,
        };
      })
      .catch(() => {
        if (generation !== fontPrepGeneration) return;
        fontPrep.value = {
          status: "ready",
          key,
          failedFamilies: [...new Set(plan.fonts.toEmbed.map((font) => font.family))],
          embeddedFamilies: [],
          embeddedBytes: 0,
        };
      });
  }, 200);
}

watch([preflight, embedFonts, mode], scheduleFontPreparation, { immediate: true });

function reasonLabel(reason: PptxFallbackReason): string {
  return t(`pptxExport.reason.${reason}` as MessageKey);
}

// 文档页面变化（MCP / 快捷键增删页面）：删页移除、新页追加，保序且不写文档
watch(
  () => livePages.value.map((page) => page.id),
  (ids) => {
    const next = reconcilePptxDialog(order.value, selected.value, ids);
    order.value = next.order;
    selected.value = next.selected;
  },
);

// 切换标签 / 文档：对话框属于旧文档，直接关闭
watch(() => docStore.active, () => emit("close"));

watch(followAvailable, (available) => {
  if (!available && ratio.value === "follow") ratio.value = "16:9";
});

onMounted(() => {
  window.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  if (fontPrepTimer) clearTimeout(fontPrepTimer);
  fontPrepGeneration += 1;
});

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && !busy.value) emit("close");
}

function toggle(id: NodeId): void {
  if (busy.value) return;
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function selectAll(): void {
  if (busy.value) return;
  selected.value = new Set(order.value);
}

function selectNone(): void {
  if (busy.value) return;
  selected.value = new Set();
}

function pickRatio(value: PptxRatio): void {
  if (busy.value) return;
  if (value === "follow" && !followAvailable.value) return;
  ratio.value = value;
}

function pickMode(value: PptxExportMode): void {
  if (busy.value) return;
  mode.value = value;
}

function toggleEmbedFonts(): void {
  if (busy.value) return;
  embedFonts.value = !embedFonts.value;
}

function onDragStart(event: DragEvent, id: NodeId): void {
  if (busy.value) return;
  dragId.value = id;
  dropTargetId.value = null;
  event.dataTransfer?.setData("text/plain", id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function onDragOver(id: NodeId): void {
  if (busy.value || !dragId.value || dragId.value === id) {
    dropTargetId.value = null;
    return;
  }
  dropTargetId.value = id;
}

function onDrop(event: DragEvent, toId: NodeId): void {
  event.preventDefault();
  if (busy.value) return;
  const fromId = dragId.value;
  dragId.value = null;
  dropTargetId.value = null;
  if (!fromId || fromId === toId) return;
  order.value = reorderPptxPages(order.value, fromId, toId);
}

function onDragEnd(): void {
  dragId.value = null;
  dropTargetId.value = null;
}

async function confirm(): Promise<void> {
  if (!canExport.value) return;
  const ids = selectedIds.value;
  busy.value = true;
  progress.value = { current: 0, total: ids.length };
  try {
    const result = await exportPptx({
      pageIds: ids,
      ratio: normalizePptxRatio(ratio.value, selectedPages.value),
      mode: mode.value,
      embedFonts: mode.value === "editable" && embedFonts.value,
      onProgress: (current, total) => {
        progress.value = { current, total };
      },
    });
    // 失败留在对话框里让用户调整；成功 / 取消都关掉
    if (result !== "error") emit("close");
  } catch (error) {
    // exportPptx 自己吞掉失败；这里兜底保证界面不会卡在 busy
    logWarn("export/pptx dialog unexpected", { error: String(error) });
  } finally {
    busy.value = false;
    progress.value = null;
  }
}
</script>

<template>
  <div class="overlay" @click.self="!busy && emit('close')">
    <div class="panel glass" role="dialog" aria-modal="true">
      <header>
        <div class="title-row">
          <h2>{{ t("pptxExport.title") }}</h2>
          <span class="count">
            {{ t("pptxExport.selectedCount", { selected: selectedIds.length, total: order.length }) }}
          </span>
        </div>
        <button class="icon" :disabled="busy" :title="t('common.close')" @click="emit('close')">✕</button>
      </header>

      <div class="body">
        <section class="column pages-column">
          <div class="section-head">
            <div class="label">{{ t("pptxExport.pages") }}</div>
            <div class="bulk">
              <button class="link" :disabled="busy || selectedIds.length === order.length" @click="selectAll">
                {{ t("pptxExport.selectAll") }}
              </button>
              <button class="link" :disabled="busy || selectedIds.length === 0" @click="selectNone">
                {{ t("pptxExport.selectNone") }}
              </button>
            </div>
          </div>
          <ul class="pages">
            <li
              v-for="page in orderedPages"
              :key="page.id"
              class="page-row"
              :class="{
                dragging: dragId === page.id,
                'drop-target': dropTargetId === page.id && dragId !== page.id,
                off: !selected.has(page.id),
              }"
              :draggable="!busy"
              @dragstart="onDragStart($event, page.id)"
              @dragover.prevent="onDragOver(page.id)"
              @drop="onDrop($event, page.id)"
              @dragend="onDragEnd"
            >
              <span class="grip" aria-hidden="true">⠿</span>
              <label class="page-check">
                <input
                  type="checkbox"
                  :checked="selected.has(page.id)"
                  :disabled="busy"
                  @change="toggle(page.id)"
                />
                <span class="page-name">{{ page.name }}</span>
                <span class="page-size">{{ page.width }} × {{ page.height }}</span>
              </label>
            </li>
          </ul>
          <p v-if="selectedIds.length === 0" class="hint warn">{{ t("pptxExport.empty") }}</p>
        </section>

        <aside class="column options-column">
          <section class="card">
            <div class="label">{{ t("pptxExport.mode") }}</div>
            <div class="options column">
              <button
                v-for="option in modeOptions"
                :key="option.value"
                class="option"
                :class="{ active: mode === option.value }"
                :disabled="busy"
                @click="pickMode(option.value)"
              >
                <span class="check" aria-hidden="true">{{ mode === option.value ? "✓" : "" }}</span>
                <span>{{ t(option.labelKey) }}</span>
              </button>
            </div>
            <p class="hint">{{ t(mode === "editable" ? "pptxExport.hintEditable" : "pptxExport.hint") }}</p>
          </section>

          <section class="card">
            <div class="label">{{ t("pptxExport.ratio") }}</div>
            <div class="options segmented">
              <button
                v-for="option in ratioOptions"
                :key="option.value"
                class="option"
                :class="{ active: ratio === option.value }"
                :disabled="busy || (option.value === 'follow' && !followAvailable)"
                @click="pickRatio(option.value)"
              >
                <span class="check" aria-hidden="true">{{ ratio === option.value ? "✓" : "" }}</span>
                <span>{{ t(option.labelKey) }}</span>
              </button>
            </div>
            <p v-if="selectedPages.length > 0 && !followAvailable" class="hint warn">
              {{ t("pptxExport.followDisabled") }}
            </p>
          </section>

          <section v-if="mode === 'editable'" class="card">
            <label class="embed-check">
              <input type="checkbox" :checked="embedFonts" :disabled="busy" @change="toggleEmbedFonts" />
              <span>{{ t("pptxExport.embedFonts") }}</span>
            </label>
            <p class="hint">{{ t("pptxExport.embedFontsHint") }}</p>

            <div class="preflight">
              <div class="section-head">
                <div class="label">{{ t("pptxExport.preflight") }}</div>
                <button class="link" :disabled="!preflight" @click="showDetails = !showDetails">
                  {{ showDetails ? t("pptxExport.preflightHide") : t("pptxExport.preflightShow") }}
                </button>
              </div>
              <p v-if="!preflight" class="hint">{{ t("pptxExport.preflightEmpty") }}</p>
              <template v-else>
                <p class="summary">
                  {{
                    fontView.checking
                      ? t("pptxExport.preflightSummaryChecking", {
                          native: preflight.nativeCount,
                          raster: preflight.rasterCount,
                        })
                      : t("pptxExport.preflightSummary", {
                          native: preflight.nativeCount,
                          raster: preflight.rasterCount,
                          fonts: preflightFontsCount,
                        })
                  }}
                </p>
                <div v-if="toEmbedFamilies.length > 0" class="font-embed">
                  <span class="label">{{ t("pptxExport.preflightFontsToEmbed") }}</span>
                  <span class="font-list">{{ toEmbedFamilies.join(", ") }}</span>
                  <span v-if="!fontView.checking && fontView.estimatedBytes > 0" class="hint">
                    {{
                      t("pptxExport.preflightEstimatedSize", {
                        size: formatPptxSize(fontView.estimatedBytes),
                      })
                    }}
                  </span>
                </div>
                <div v-if="showDetails" class="details">
                  <p v-if="fontView.checking" class="hint">{{ t("pptxExport.preflightFontsChecking") }}</p>
                  <p v-else-if="preflightEmpty" class="hint">{{ t("pptxExport.preflightNone") }}</p>
                  <ul v-if="preflight.fallbackEntries.length > 0" class="entries">
                    <li
                      v-for="(entry, index) in preflight.fallbackEntries"
                      :key="`${entry.pageId}-${entry.nodeId}-${index}`"
                    >
                      <span class="entry-page">{{ entry.pageName }}</span>
                      <span class="entry-name">{{ entry.nodeName }}</span>
                      <span class="entry-reason">{{ reasonLabel(entry.reason) }}</span>
                    </li>
                  </ul>
                  <div v-if="fontView.fontFallbackFamilies.length > 0" class="font-fallback">
                    <span class="label">{{ t("pptxExport.preflightFontFallback") }}</span>
                    <span class="font-list">{{ fontView.fontFallbackFamilies.join(", ") }}</span>
                  </div>
                </div>
              </template>
            </div>
          </section>
        </aside>
      </div>

      <footer>
        <div class="footer-note">
          <p v-if="busy" class="hint progress">
            {{
              progress && progress.current > 0
                ? t("pptxExport.progress", { current: progress.current, total: progress.total })
                : t("pptxExport.exporting")
            }}
          </p>
        </div>
        <div class="footer-actions">
          <button class="ghost" :disabled="busy" @click="emit('close')">{{ t("common.cancel") }}</button>
          <button class="primary" :disabled="!canExport" @click="confirm">
            {{ busy ? t("pptxExport.exporting") : t("pptxExport.export") }}
          </button>
        </div>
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
  padding: 24px;
  background: rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(2px);
}

.panel {
  width: min(760px, calc(100vw - 32px));
  height: min(560px, calc(100vh - 48px));
  border-radius: var(--radius-lg);
  border: 1px solid var(--hairline-strong);
  background: var(--surface);
  box-shadow: var(--shadow-float);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--hairline);
  flex: none;
}

.title-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.count {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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
.link:disabled,
button:disabled {
  opacity: 0.5;
  cursor: default;
}

.body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 16px;
  padding: 16px 18px;
  overflow: hidden;
}

.column {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.options-column {
  overflow-y: auto;
  padding-right: 2px;
  gap: 10px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
}

.label {
  font-size: 11px;
  color: var(--text-faint);
}

.bulk {
  display: flex;
  gap: 10px;
}

.link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.pages {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border: 1px solid var(--hairline);
  border-radius: 8px;
}

.page-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-bottom: 1px solid var(--hairline);
  cursor: grab;
}

.page-row:last-child {
  border-bottom: none;
}

.page-row.dragging {
  opacity: 0.45;
}

.page-row.drop-target {
  background: var(--tint-4);
  box-shadow: inset 0 0 0 1px var(--accent);
}

.page-row.off .page-name,
.page-row.off .page-size {
  color: var(--text-faint);
}

.grip {
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1;
}

.page-check {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  cursor: pointer;
}

.page-check input {
  margin: 0;
  accent-color: var(--accent);
}

.page-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text);
}

.page-size {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.card {
  border: 1px solid var(--hairline);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: none;
}

.options {
  display: flex;
  gap: 6px;
}

.options.column {
  flex-direction: column;
  gap: 4px;
}

.options.segmented {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.options.segmented .option {
  min-width: 0;
  justify-content: center;
  padding: 6px 4px;
  font-size: 11px;
  line-height: 1.3;
  text-align: center;
  white-space: normal;
  word-break: keep-all;
}

.options.segmented .check {
  display: none;
}

.option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--hairline);
  background: transparent;
  color: var(--text-dim);
  border-radius: 7px;
  padding: 6px 9px;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.option.active {
  color: var(--text);
  border-color: var(--accent);
  background: var(--tint-4);
}

.check {
  width: 12px;
  flex: none;
  color: var(--accent);
  font-size: 11px;
}

.embed-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text);
  cursor: pointer;
}

.embed-check input {
  margin: 0;
  accent-color: var(--accent);
}

.preflight {
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.summary {
  margin: 0;
  font-size: 12px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.font-embed,
.font-fallback {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  color: var(--text-dim);
}

.font-list {
  font-size: 11px;
  color: var(--text-dim);
  word-break: break-word;
}

.details {
  border-top: 1px solid var(--hairline);
  padding-top: 6px;
  max-height: 150px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.entries {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.entries li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  color: var(--text-dim);
}

.entry-page {
  color: var(--text-faint);
  flex: none;
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.entry-reason {
  flex: none;
  color: var(--warning, #b45309);
}

.hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}

.hint.warn {
  color: var(--warning, #b45309);
}

.hint.progress {
  color: var(--text-dim);
}

footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-top: 1px solid var(--hairline);
}

.footer-note {
  flex: 1;
  min-width: 0;
  min-height: 16px;
}

.footer-actions {
  display: flex;
  gap: 8px;
  flex: none;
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

@media (max-width: 680px) {
  .overlay {
    padding: 12px;
  }

  .panel {
    width: calc(100vw - 24px);
    height: auto;
    max-height: calc(100vh - 24px);
  }

  .body {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }

  .pages {
    max-height: 220px;
  }

  .options-column {
    overflow: visible;
  }
}
</style>
