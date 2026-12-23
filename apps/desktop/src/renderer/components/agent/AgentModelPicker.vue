<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AiModelInfo } from "../../../shared/ipc";
import { modelBadgeKey } from "../../agent";
import { t } from "../../i18n";
import Icon from "../Icon.vue";

const props = defineProps<{
  model: AiModelInfo | undefined;
  models: AiModelInfo[];
  disabled: boolean;
}>();

const emit = defineEmits<{
  (e: "select", key: string): void;
  (e: "focus-input"): void;
}>();

const modelMenuOpen = ref(false);
const modelQuery = ref("");
const activeModelIndex = ref(0);
const modelSearchEl = ref<HTMLInputElement | null>(null);
const modelPickerEl = ref<HTMLElement | null>(null);
const modelMenuEl = ref<HTMLElement | null>(null);

const filteredModels = computed(() => {
  const query = modelQuery.value.trim().toLowerCase();
  if (!query) return props.models;
  return props.models.filter(
    (item) =>
      item.name.toLowerCase().includes(query) ||
      item.id.toLowerCase().includes(query) ||
      item.providerName.toLowerCase().includes(query),
  );
});

const modelGroups = computed(() => {
  let index = 0;
  const groups: Array<{
    providerId: string;
    providerName: string;
    items: Array<{ item: AiModelInfo; index: number }>;
  }> = [];
  const byProvider = new Map<string, (typeof groups)[number]>();
  for (const item of filteredModels.value) {
    let group = byProvider.get(item.providerId);
    if (!group) {
      group = { providerId: item.providerId, providerName: item.providerName, items: [] };
      byProvider.set(item.providerId, group);
      groups.push(group);
    }
    group.items.push({ item, index });
    index += 1;
  }
  return groups;
});

function openModelMenu(): void {
  if (props.disabled) return;
  modelMenuOpen.value = true;
  modelQuery.value = "";
  activeModelIndex.value = 0;
  void nextTick(() => modelSearchEl.value?.focus());
}

function closeModelMenu(): void {
  modelMenuOpen.value = false;
  modelQuery.value = "";
  activeModelIndex.value = 0;
}

function toggleModelMenu(): void {
  if (modelMenuOpen.value) closeModelMenu();
  else openModelMenu();
}

function pickModel(key: string): void {
  emit("select", key);
  closeModelMenu();
  emit("focus-input");
}

function moveActiveModel(delta: number): void {
  const list = filteredModels.value;
  if (list.length === 0) return;
  activeModelIndex.value = (activeModelIndex.value + delta + list.length) % list.length;
}

function onModelSearchKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveActiveModel(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveActiveModel(-1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    const item = filteredModels.value[activeModelIndex.value];
    if (item) pickModel(item.key);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeModelMenu();
    emit("focus-input");
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!modelMenuOpen.value) return;
  const target = event.target as Node | null;
  if (modelPickerEl.value?.contains(target) || modelMenuEl.value?.contains(target)) return;
  closeModelMenu();
}

watch(modelQuery, () => {
  activeModelIndex.value = 0;
});

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) closeModelMenu();
  },
);

watch(
  () => props.models.map((item) => item.key).join("\u0000"),
  () => {
    if (activeModelIndex.value >= filteredModels.value.length) {
      activeModelIndex.value = Math.max(0, filteredModels.value.length - 1);
    }
  },
);

onMounted(() => document.addEventListener("pointerdown", onDocumentPointerDown, true));
onBeforeUnmount(() => document.removeEventListener("pointerdown", onDocumentPointerDown, true));
</script>

<template>
  <div ref="modelPickerEl" class="model-picker">
    <button
      class="model-pill"
      type="button"
      :disabled="disabled"
      :aria-expanded="modelMenuOpen"
      aria-haspopup="listbox"
      :title="model ? `${model.providerName} · ${model.id}` : undefined"
      @click="toggleModelMenu"
    >
      <span v-if="model" class="model-provider">{{ model.providerName }}</span>
      <span class="model-name">{{ model ? model.name : t("ai.model.select") }}</span>
      <span v-if="model" class="cap" :class="{ vision: model.vision }">{{ t(modelBadgeKey(model)) }}</span>
      <Icon name="chevron" :size="11" class="model-chevron" :class="{ open: modelMenuOpen }" />
    </button>
  </div>
  <div v-if="modelMenuOpen" ref="modelMenuEl" class="model-menu">
    <div class="model-search">
      <Icon name="search" :size="13" class="model-search-icon" />
      <input
        ref="modelSearchEl"
        v-model="modelQuery"
        class="model-search-input"
        type="text"
        :placeholder="t('ai.model.search')"
        spellcheck="false"
        autocomplete="off"
        @keydown="onModelSearchKeydown"
      />
    </div>
    <div class="model-list" role="listbox">
      <template v-for="group in modelGroups" :key="group.providerId">
        <div class="model-group-label">{{ group.providerName }}</div>
        <button
          v-for="entry in group.items"
          :key="entry.item.key"
          class="model-option"
          :class="{ active: entry.index === activeModelIndex, selected: entry.item.key === model?.key }"
          type="button"
          role="option"
          :aria-selected="entry.item.key === model?.key"
          @mouseenter="activeModelIndex = entry.index"
          @click="pickModel(entry.item.key)"
        >
          <span class="model-option-main">
            <span class="model-option-name">{{ entry.item.name }}</span>
            <span class="model-option-id">{{ entry.item.id }}</span>
          </span>
          <span class="cap" :class="{ vision: entry.item.vision }">{{ t(modelBadgeKey(entry.item)) }}</span>
        </button>
      </template>
      <div v-if="filteredModels.length === 0" class="model-empty">{{ t("ai.model.noMatch") }}</div>
    </div>
  </div>
</template>
