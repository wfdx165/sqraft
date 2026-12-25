<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AiModelInfo } from "../../../shared/ipc";
import type { AgentConversation } from "../../agent";
import { MAX_AGENT_QUEUE } from "../../agent";
import { addAgentImageFiles, agentImageFileFromBytes, classifyAgentInputFiles } from "../../agent-input";
import {
  attachAgentFiles,
  designSpecUi,
  filesForTab,
  isParsingAttachments,
  refreshDesignSpec,
  removeAgentFile,
  workspaceRootForTab,
} from "../../agent-files";
import { isAcceptedAgentImage } from "../../agent-images";
import { AI_DOCUMENT_ACCEPT, AI_TEXT_ACCEPT } from "../../../shared/ai-files";
import { classifyAgentPaste } from "../../agent-panel-interactions";
import { t } from "../../i18n";
import { showToast } from "../../toast";
import Icon from "../Icon.vue";
import AgentModelPicker from "./AgentModelPicker.vue";
import AgentQueue from "./AgentQueue.vue";

const props = defineProps<{
  conv: AgentConversation;
  model: AiModelInfo | undefined;
  models: AiModelInfo[];
  configured: boolean;
  vision: boolean;
  canSend: boolean;
  canQueue: boolean;
  placeholder: string;
}>();

const emit = defineEmits<{
  (e: "send"): void;
  (e: "stop"): void;
  (e: "draft-input", value: string): void;
  (e: "remove-attachment", id: string): void;
  (e: "clear-queue"): void;
  (e: "remove-queue", id: string): void;
  (e: "select-model", key: string): void;
  (e: "generate-design"): void;
}>();

const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const fileAccept = `${IMAGE_ACCEPT},${AI_TEXT_ACCEPT},${AI_DOCUMENT_ACCEPT}`;

const textareaEl = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);
const attachedTextFiles = computed(() => filesForTab(props.conv.tabId));
const parsingAttachments = computed(() => isParsingAttachments(props.conv.tabId));
const designSpec = computed(() => designSpecUi[props.conv.tabId] ?? null);
const workspaceRoot = computed(() => workspaceRootForTab(props.conv.tabId));

watch(
  workspaceRoot,
  (root, previous) => {
    if (root !== previous) void refreshDesignSpec(props.conv.tabId);
  },
  { immediate: true },
);

function resizeTextarea(): void {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
}

function focus(): void {
  void nextTick(() => textareaEl.value?.focus());
}

defineExpose({ focus });

onMounted(() => resizeTextarea());

onBeforeUnmount(() => {
  dragOver.value = false;
});

watch(
  () => props.conv.draft,
  () => resizeTextarea(),
  { flush: "post" },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    emit("send");
  }
}

function onDraftInput(event: Event): void {
  emit("draft-input", (event.target as HTMLTextAreaElement).value);
  resizeTextarea();
}

function pickFiles(): void {
  fileInput.value?.click();
}

function onFileInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  addFiles(files);
}

function addFiles(files: File[]): void {
  if (files.length === 0) return;
  const grouped = classifyAgentInputFiles(files);
  if (grouped.images.length > 0) void addAgentImageFiles(props.conv.tabId, grouped.images);
  const attachments = [...grouped.textFiles, ...grouped.documentFiles];
  if (attachments.length > 0) void attachAgentFiles(props.conv.tabId, attachments);
  if (grouped.legacyOffice.length > 0) showToast(t("ai.input.legacyOfficeUnsupported"), "error");
  if (grouped.unsupported.length > 0) showToast(t("ai.input.fileUnsupported"), "error");
}

function onPaste(event: ClipboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".model-search")) return;
  const clipboard = event.clipboardData;
  const imageFiles = Array.from(clipboard?.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  for (const file of Array.from(clipboard?.files ?? [])) {
    if (isAcceptedAgentImage(file) && !imageFiles.includes(file)) imageFiles.push(file);
  }
  const text = clipboard?.getData("text/plain") ?? "";
  const kind = classifyAgentPaste({
    types: Array.from(clipboard?.types ?? []),
    imageFiles,
    fileCount: clipboard?.files?.length ?? 0,
    text,
  });
  // 纯文本 / HTML：交给 textarea 原生粘贴，不劫持
  if (kind.kind === "text") return;
  const selection =
    target instanceof HTMLTextAreaElement
      ? {
          start: target.selectionStart ?? target.value.length,
          end: target.selectionEnd ?? target.value.length,
        }
      : null;
  event.preventDefault();
  if (kind.kind === "images") {
    addFiles(kind.files);
    return;
  }
  void (async () => {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await window.sqraft.app.readClipboardImage();
    } catch {
      bytes = null;
    }
    if (bytes && bytes.length > 0) {
      const file = agentImageFileFromBytes(bytes, t("ai.input.image"));
      if (file) {
        addFiles([file]);
        return;
      }
    }
    // 文件格式未读出图片时，纯文本兜底插回光标处
    if (text && target instanceof HTMLTextAreaElement && selection) {
      target.setRangeText(text, selection.start, selection.end, "end");
      target.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })();
}

function onDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  dragOver.value = true;
}

function onDragLeave(event: DragEvent): void {
  if (event.currentTarget === event.target) dragOver.value = false;
}

function onDrop(event: DragEvent): void {
  dragOver.value = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  addFiles(files);
}

function onSelectModel(key: string): void {
  emit("select-model", key);
}

function onRemoveAttachment(id: string): void {
  emit("remove-attachment", id);
}

function onRemoveTextFile(id: string): void {
  removeAgentFile(props.conv.tabId, id);
}

function onRemoveQueue(id: string): void {
  emit("remove-queue", id);
}

function onSend(): void {
  if (props.conv.running) {
    if (!props.canQueue) return;
    if (props.conv.queue.length >= MAX_AGENT_QUEUE) {
      showToast(t("ai.queue.full", { max: MAX_AGENT_QUEUE }), "error");
      return;
    }
  } else if (!props.canSend) {
    return;
  }
  emit("send");
}
</script>

<template>
  <footer class="composer" @paste="onPaste">
    <AgentQueue
      v-if="conv.queue.length > 0"
      :queue="conv.queue"
      :paused="conv.queuePaused"
      @clear="emit('clear-queue')"
      @remove="onRemoveQueue"
    />
    <div
      class="input-dock"
      :class="{ dragging: dragOver, wrongModel: conv.attachments.length > 0 && !vision }"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div v-if="conv.attachments.length > 0" class="attachments">
        <div v-for="image in conv.attachments" :key="image.id" class="attachment">
          <img :src="image.dataUrl" :alt="image.name" />
          <button type="button" :aria-label="t('ai.input.remove')" @click="onRemoveAttachment(image.id)">✕</button>
        </div>
      </div>

      <div v-if="designSpec || attachedTextFiles.length > 0" class="file-context">
        <span
          v-if="designSpec"
          class="design-status"
          :title="
            designSpec.totalChars
              ? `${designSpec.source} · ${designSpec.injectedChars ?? designSpec.totalChars}/${designSpec.totalChars}`
              : designSpec.source
          "
        >
          <span class="design-status-dot" aria-hidden="true"></span>
          {{ t("ai.input.designLoaded") }}<template v-if="designSpec.truncated">{{ t("ai.input.designTruncated") }}</template>
        </span>
        <span
          v-for="file in attachedTextFiles"
          :key="file.id"
          class="file-chip"
          :class="{ parsing: file.status === 'parsing' }"
          :title="file.name"
        >
          <span class="file-chip-kind">{{ file.kind.toUpperCase() }}</span>
          <span class="file-chip-name">{{ file.name }}</span>
          <span v-if="file.status === 'parsing'" class="file-chip-meta">{{ t("ai.input.fileParsing") }}</span>
          <template v-else>
            <span v-if="file.pages" class="file-chip-meta">{{ t("ai.input.attachmentPages", { pages: file.pages }) }}</span>
            <span v-if="file.truncated" class="file-chip-meta">{{ t("ai.input.attachmentTruncated") }}</span>
          </template>
          <button type="button" :aria-label="t('ai.input.remove')" @click="onRemoveTextFile(file.id)">✕</button>
        </span>
      </div>

      <textarea
        ref="textareaEl"
        :value="conv.draft"
        class="input"
        rows="1"
        :placeholder="placeholder"
        @input="onDraftInput"
        @keydown="onKeydown"
      />
      <p v-if="conv.attachments.length > 0 && !vision" class="model-warning">
        {{ t("ai.input.visionOnly") }}
      </p>

      <div class="composer-row">
        <AgentModelPicker
          :model="model"
          :models="models"
          :disabled="conv.running"
          @select="onSelectModel"
          @focus-input="focus"
        />
        <button
          class="ghost attach"
          type="button"
          :disabled="!model"
          :title="t('ai.input.attachHint')"
          :aria-label="t('ai.input.attachHint')"
          @click="pickFiles"
        >
          <Icon name="paperclip" :size="14" />
        </button>
        <button
          class="ghost design-button"
          type="button"
          :disabled="!model || !configured || conv.running || parsingAttachments"
          :title="t('ai.input.designSpecHint')"
          :aria-label="t('ai.input.designSpecHint')"
          @click="emit('generate-design')"
        >
          {{ t("ai.input.designSpec") }}
        </button>
        <input
          ref="fileInput"
          class="file-input"
          type="file"
          :accept="fileAccept"
          multiple
          @change="onFileInput"
        />
        <button v-if="conv.running" class="send stop" type="button" @click="emit('stop')">
          <span class="stop-dot" />
          {{ t("ai.action.stop") }}
        </button>
        <button v-else class="send" :class="{ active: canSend }" type="button" :disabled="!canSend" @click="onSend">
          <Icon name="arrow-up" :size="15" />
        </button>
      </div>
    </div>
  </footer>
</template>
