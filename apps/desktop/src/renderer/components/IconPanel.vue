<script setup lang="ts">
/**
 * 左栏「图标」标签：内置 Lucide 图标库（2177 个），搜索 / 分类 / 最近 / 尺寸。
 *
 * 目录按需加载（不进首屏包）；点击插入到选中容器或视口中心，拖到画布则落在松手处。
 * 右键「替换图标…」进入替换模式：点一个图标原地换掉选中的图标，位置、尺寸、颜色不变。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { ICON_CATEGORY_IDS } from "@sqraft/ai-tools";
import type { MessageKey } from "../../shared/i18n";
import type { IconEntry } from "../icon-library/catalog";
import { loadIconCatalog } from "../icon-library/catalog";
import { categoriesOf, type IconCategory } from "../icon-library/categories";
import { isLocked } from "../canvas/hit";
import { localizeError } from "../errors";
import { ICON_SIZES } from "../icon-library/constants";
import { iconPanelUi, cancelIconReplace, setIconSize } from "../icon-library/icon-panel";
import { iconFrameFor, insertIconFromPanel, replaceIcon } from "../icon-library/insert";
import { iconRecents, rememberIcon } from "../icon-library/recents";
import { searchIcons } from "../icon-library/search";
import { ui } from "../store";
import { t } from "../i18n";
import { showToast } from "../toast";
import { vTip } from "../tooltip";

const PAGE = 240;

const catalog = shallowRef<IconEntry[] | null>(null);
const loading = ref(false);
const failed = ref(false);
const query = ref("");
/** 防抖后的查询词：输入框即时响应，过滤晚 90ms 才跑。 */
const effectiveQuery = ref("");
const active = ref<"all" | "recent" | IconCategory>("all");
const limit = ref(PAGE);
let disposed = false;
let queryTimer: number | undefined;

watch(query, (value) => {
  window.clearTimeout(queryTimer);
  queryTimer = window.setTimeout(() => {
    effectiveQuery.value = value;
  }, 90);
});

const CATEGORY_LABELS: Record<IconCategory, MessageKey> = {
  navigation: "icons.categories.navigation",
  actions: "icons.categories.actions",
  media: "icons.categories.media",
  files: "icons.categories.files",
  communication: "icons.categories.communication",
  people: "icons.categories.people",
  devices: "icons.categories.devices",
  time: "icons.categories.time",
  nature: "icons.categories.nature",
  commerce: "icons.categories.commerce",
  layout: "icons.categories.layout",
  status: "icons.categories.status",
  other: "icons.categories.other",
};

const CATEGORY_IDS: readonly IconCategory[] = ICON_CATEGORY_IDS;

async function ensureLoaded(): Promise<void> {
  if (catalog.value || loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    const result = await loadIconCatalog();
    if (!disposed) catalog.value = result.icons;
  } catch {
    if (!disposed) failed.value = true;
  } finally {
    if (!disposed) loading.value = false;
  }
}

// 只有切到图标标签才加载目录；打开文档时不预先下载
watch(
  () => ui.tab,
  (tab) => {
    if (tab === "icons") void ensureLoaded();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  window.clearTimeout(queryTimer);
});

/** 分类推断只做一次：名字 + 标签分词，2 千个图标也不值得每次输入都重算。 */
const categoryCache = new Map<string, IconCategory[]>();
function categoriesFor(entry: IconEntry): IconCategory[] {
  const cached = categoryCache.get(entry.name);
  if (cached) return cached;
  const value = categoriesOf(entry.name, entry.tags);
  categoryCache.set(entry.name, value);
  return value;
}

const byName = computed(() => {
  const map = new Map<string, IconEntry>();
  for (const entry of catalog.value ?? []) map.set(entry.name, entry);
  return map;
});

const filtered = computed<IconEntry[]>(() => {
  const icons = catalog.value;
  if (!icons) return [];
  const category = active.value;
  if (effectiveQuery.value.trim()) {
    let list = searchIcons(icons, effectiveQuery.value, { limit: 5000 });
    if (category !== "all" && category !== "recent") {
      list = list.filter((entry) => categoriesFor(entry).includes(category));
    }
    return list;
  }
  if (category === "recent") {
    return iconRecents.names.map((name) => byName.value.get(name)).filter((entry): entry is IconEntry => Boolean(entry));
  }
  if (category === "all") return icons;
  return icons.filter((entry) => categoriesFor(entry).includes(category));
});

const visible = computed(() => filtered.value.slice(0, limit.value));
const remaining = computed(() => Math.max(0, filtered.value.length - visible.value.length));

watch([effectiveQuery, active], () => {
  limit.value = PAGE;
});

/** 替换模式的目标（图标被删或切到别的文档后自动失效）。 */
const replaceFrame = computed(() => {
  void ui.version;
  const id = iconPanelUi.replaceFrameId;
  if (!id) return null;
  return iconFrameFor(id);
});
const replaceName = computed(() => replaceFrame.value?.name.replace(/^icon\//, "") ?? "");

watch(replaceFrame, (frame) => {
  if (iconPanelUi.replaceFrameId && !frame) cancelIconReplace();
});

function report(error: unknown): void {
  showToast(localizeError(error), "error");
}

function pick(entry: IconEntry): void {
  const frameId = iconPanelUi.replaceFrameId;
  if (frameId) {
    if (!iconFrameFor(frameId)) {
      cancelIconReplace();
      return;
    }
    if (isLocked(frameId)) {
      showToast(t("inspector.lockedHint"), "error");
      cancelIconReplace();
      return;
    }
    void replaceIcon(frameId, entry)
      .then(() => {
        rememberIcon(entry.name);
        cancelIconReplace();
      })
      .catch(report);
    return;
  }
  try {
    if (insertIconFromPanel(entry, iconPanelUi.size)) rememberIcon(entry.name);
  } catch (error) {
    report(error);
  }
}

function drag(entry: IconEntry, event: DragEvent): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData("application/x-sqraft-icon", entry.name);
  event.dataTransfer.effectAllowed = "copy";
}

function clearQuery(): void {
  query.value = "";
}
</script>

<template>
  <div class="panel">
    <header>
      <span class="micro-label">{{ t("panel.icons") }}</span>
      <span class="count">{{ catalog?.length ?? 0 }}</span>
    </header>

    <div v-if="iconPanelUi.replaceFrameId" class="replace">
      <span class="replace-text">{{ t("icons.replaceHint", { name: replaceName }) }}</span>
      <button class="replace-cancel" @click="cancelIconReplace">{{ t("icons.replaceCancel") }}</button>
    </div>

    <div class="search-row">
      <input
        v-model="query"
        class="search"
        :placeholder="t('icons.searchPlaceholder')"
        spellcheck="false"
        @keydown.esc="clearQuery"
      />
    </div>

    <div class="filter-row">
      <select v-model="active" class="filter" :aria-label="t('icons.category')">
        <option value="all">{{ t("icons.all") }}</option>
        <option value="recent">{{ t("icons.recent") }}</option>
        <option v-for="id in CATEGORY_IDS" :key="id" :value="id">{{ t(CATEGORY_LABELS[id]) }}</option>
      </select>
    </div>

    <div v-if="loading" class="state">{{ t("icons.loading") }}</div>
    <button v-else-if="failed" type="button" class="state retry" @click="ensureLoaded">{{ t("icons.loadFailed") }}</button>
    <div v-else-if="!visible.length" class="state">
      {{ active === "recent" && !effectiveQuery ? t("icons.recentEmpty") : t("icons.empty") }}
    </div>
    <div v-else class="grid">
      <button
        v-for="entry in visible"
        :key="entry.name"
        class="cell"
        draggable="true"
        :aria-label="entry.name"
        v-tip="{ label: entry.name }"
        @click="pick(entry)"
        @dragstart="drag(entry, $event)"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path v-for="(d, index) in entry.paths" :key="index" :d="d" />
        </svg>
      </button>
    </div>

    <button v-if="remaining > 0" class="more" @click="limit += PAGE">
      {{ t("icons.more", { n: remaining }) }}
    </button>

    <footer class="sizes">
      <span class="size-label">{{ t("icons.size") }}</span>
      <button
        v-for="size in ICON_SIZES"
        :key="size"
        class="size"
        :class="{ on: size === iconPanelUi.size }"
        @click="setIconSize(size)"
      >
        {{ size }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 12px 8px;
}

.count {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-faint);
}

.replace {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 8px 8px;
  padding: 6px 8px;
  border: 1px solid var(--accent-line);
  border-radius: 8px;
  background: var(--accent-soft);
  font-size: 11px;
  color: var(--text);
}

.replace-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.replace-cancel {
  flex: none;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.search-row {
  padding: 0 8px 6px;
}

.search {
  width: 100%;
  box-sizing: border-box;
  height: 27px;
  padding: 0 9px;
  border: 1px solid var(--hairline);
  border-radius: 8px;
  background: var(--tint-3);
  color: var(--text);
  font-size: 11.5px;
  font-family: inherit;
  outline: none;
  transition:
    border-color var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease);
}

.search:focus {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.filter-row {
  padding: 0 8px 8px;
}

.filter {
  width: 100%;
  height: 25px;
  padding: 0 6px;
  border: 1px solid var(--hairline);
  border-radius: 7px;
  background: var(--tint-3);
  color: var(--text-dim);
  font-size: 11px;
  font-family: inherit;
}

.state {
  padding: 14px 12px;
  color: var(--text-dim);
  font-size: 11.5px;
}

.retry {
  display: block;
  width: 100%;
  border: none;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.retry:hover {
  color: var(--text);
}

.grid {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
  gap: 4px;
  padding: 0 8px 8px;
  align-content: start;
}

.cell {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease);
}

.cell:hover {
  background: var(--tint-6);
  border-color: var(--hairline);
  color: var(--text);
}

.cell:active {
  background: var(--accent-soft);
  color: var(--accent);
}

.cell svg {
  width: 20px;
  height: 20px;
  pointer-events: none;
}

.more {
  margin: 0 8px 8px;
  padding: 6px 8px;
  border: 1px dashed var(--hairline-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.more:hover {
  color: var(--text);
  border-color: var(--accent-line);
}

.sizes {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px 10px;
  border-top: 1px solid var(--hairline);
}

.size-label {
  margin-right: 2px;
  font-size: 10px;
  color: var(--text-faint);
}

.size {
  height: 22px;
  min-width: 26px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
}

.size:hover {
  background: var(--tint-6);
  color: var(--text);
}

.size.on {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}
</style>
