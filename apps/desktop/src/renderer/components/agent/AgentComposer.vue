<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { AiModelInfo, AiWorkspaceAttachmentFile } from "../../../shared/ipc";
import type { AgentConversation } from "../../agent";
import { MAX_AGENT_QUEUE } from "../../agent";
import {
  addAgentImageFiles,
  agentImageFileFromBytes,
  attachWorkspaceImage,
  classifyAgentInputFiles,
  newAgentImageId,
  validateWorkspaceImage,
} from "../../agent-input";
import {
  attachAgentFiles,
  attachWorkspaceFile,
  designSpecUi,
  filesForTab,
  isParsingAttachments,
  refreshDesignSpec,
  removeAgentFile,
  validateWorkspaceAttachment,
  workspaceRootForTab,
} from "../../agent-files";
import {
  detectTypedMention,
  filterMentionFiles,
  insertMentionReference,
  mentionArrowTarget,
  mentionDeleteRange,
  mentionKindBadge,
  mentionSegments,
  mentionSpanAt,
  mentionTargetsEqual,
  mentionUnitRange,
  mentionedWorkspacePaths,
  moveMentionActive,
  newMentionSpanId,
  normalizeMentionSelection,
  normalizeMentionSpans,
  refreshMentionToken,
  removeMentionTokens,
  splitMentionPath,
  updateMentionSpans,
  type MentionSpan,
  type MentionSpanTarget,
  type MentionTextEdit,
  type MentionToken,
} from "../../agent-mention";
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
const mentionListEl = ref<HTMLElement | null>(null);
const dragOver = ref(false);
const inputScrollTop = ref(0);
const draftSegments = computed(() => mentionSegments(props.conv.draft, props.conv.mentionSpans ?? []));
const attachedTextFiles = computed(() => filesForTab(props.conv.tabId));
const parsingAttachments = computed(() => isParsingAttachments(props.conv.tabId));
const designSpec = computed(() => designSpecUi[props.conv.tabId] ?? null);
const workspaceRoot = computed(() => workspaceRootForTab(props.conv.tabId));

interface MentionPopupState {
  open: boolean;
  start: number;
  caret: number;
  query: string;
  root: string | null;
  loading: boolean;
  failed: boolean;
  files: AiWorkspaceAttachmentFile[];
  truncated: boolean;
  activeIndex: number;
  requestSeq: number;
}

const mention = reactive<MentionPopupState>({
  open: false,
  start: 0,
  caret: 0,
  query: "",
  root: null,
  loading: false,
  failed: false,
  files: [],
  truncated: false,
  activeIndex: 0,
  requestSeq: 0,
});

const mentionedPaths = computed(() => mentionedWorkspacePaths(props.conv.mentionSpans ?? []));
const mentionAvailableFiles = computed(() => filterMentionFiles(mention.files, "", mentionedPaths.value));
const mentionFiltered = computed(() =>
  filterMentionFiles(mention.files, mention.query, mentionedPaths.value),
);
const mentionHint = computed(() => {
  if (!mention.open) return "";
  if (!mention.root) return t("ai.mention.unsaved");
  if (mention.loading) return t("ai.mention.loading");
  if (mention.failed) return t("ai.mention.unreadable");
  if (mention.files.length === 0) return t("ai.mention.empty");
  if (mentionAvailableFiles.value.length === 0) return t("ai.mention.allAlreadyAdded");
  if (mentionFiltered.value.length === 0) return t("ai.mention.noMatch");
  return "";
});
const mentionLimitHint = computed(
  () => mention.open && !mention.loading && !mention.failed && mention.truncated,
);

let composing = false;
let lastDraftValue = props.conv.draft;
let snappingSelection = false;
/** `beforeinput` 前记录的旧选区（外部 / 内部程序化编辑也会显式写入），用于精确映射 span */
let pendingEdit: MentionTextEdit | null = null;
let compositionEdit: MentionTextEdit | null = null;

function hasSpanForTarget(spans: readonly MentionSpan[], target: MentionSpanTarget): boolean {
  return spans.some((span) => mentionTargetsEqual(span.target, target));
}

function removeAttachmentForSpan(span: MentionSpan): void {
  const target = span.target;
  if (target.kind === "image") {
    emit("remove-attachment", target.id);
    return;
  }
  const file = filesForTab(props.conv.tabId).find((item) => item.name === target.name);
  if (file) removeAgentFile(props.conv.tabId, file.id);
}

/** 文本变化后按显式编辑区间平移 / 丢弃 span；被丢弃的 span 若已无其他 token 引用，联动移除对应附件。 */
function applySpanUpdate(prev: string, next: string, edit: MentionTextEdit): void {
  const update = updateMentionSpans(prev, next, props.conv.mentionSpans ?? [], edit);
  props.conv.mentionSpans = update.spans;
  for (const span of update.dropped) {
    if (!hasSpanForTarget(update.spans, span.target)) removeAttachmentForSpan(span);
  }
}

/** 按断言移除输入框 token 并同步草稿；返回移除的 spans 供调用方联动附件。 */
function removeTokensMatching(match: (span: MentionSpan) => boolean): MentionSpan[] {
  const result = removeMentionTokens(props.conv.draft, props.conv.mentionSpans ?? [], match);
  if (result.removed.length === 0) return [];
  props.conv.mentionSpans = result.spans;
  lastDraftValue = result.value;
  emit("draft-input", result.value);
  return result.removed;
}

/** 反向联动：移除附件 chip 时，删掉输入框里指向它的所有 `@文件名 ` token。 */
function removeTokensByTarget(target: MentionSpanTarget): void {
  removeTokensMatching((span) => mentionTargetsEqual(span.target, target));
}

/** 附件添加失败：仅在原会话中精确回滚本次插入的 token（id 命中才删，避免误删重新选择的新 token）。 */
function rollbackMentionSpan(conv: AgentConversation, spanId: string): void {
  if (props.conv !== conv) return;
  const spans = props.conv.mentionSpans ?? [];
  if (!spans.some((span) => span.id === spanId)) return;
  const removed = removeTokensMatching((span) => span.id === spanId);
  const remaining = props.conv.mentionSpans ?? [];
  for (const span of removed) {
    if (!hasSpanForTarget(remaining, span.target)) removeAttachmentForSpan(span);
  }
}

function normalizeSelectionNow(): void {
  const el = textareaEl.value;
  if (!el || snappingSelection) return;
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  const next = normalizeMentionSelection(el.value, props.conv.mentionSpans ?? [], start, end);
  if (next.start === start && next.end === end) return;
  snappingSelection = true;
  el.setSelectionRange(next.start, next.end);
  snappingSelection = false;
}

function closeMention(): void {
  if (!mention.open) return;
  mention.open = false;
  mention.requestSeq += 1;
  mention.loading = false;
  mention.files = [];
  mention.activeIndex = 0;
}

function openMentionAt(start: number, caret: number): void {
  mention.open = true;
  mention.start = start;
  mention.caret = caret;
  mention.query = "";
  mention.root = workspaceRootForTab(props.conv.tabId);
  mention.loading = false;
  mention.failed = false;
  mention.files = [];
  mention.truncated = false;
  mention.activeIndex = 0;
  const root = mention.root;
  if (!root) return;
  const seq = ++mention.requestSeq;
  mention.loading = true;
  void window.sqraft.ai
    .listWorkspaceAttachments(root)
    .then((result) => {
      if (!mention.open || mention.requestSeq !== seq) return;
      mention.loading = false;
      if (!result.ok) {
        mention.failed = true;
        mention.files = [];
        mention.truncated = false;
        return;
      }
      mention.files = result.files;
      mention.truncated = result.truncated === true;
      mention.activeIndex = 0;
    })
    .catch(() => {
      if (!mention.open || mention.requestSeq !== seq) return;
      mention.loading = false;
      mention.failed = true;
    });
}

function handleMentionTextChange(next: string, caret: number): void {
  if (mention.open) {
    const token = refreshMentionToken(next, caret, mention.start);
    if (!token) {
      closeMention();
      return;
    }
    const changed = token.query !== mention.query;
    mention.caret = token.caret;
    mention.query = token.query;
    if (changed) mention.activeIndex = 0;
    return;
  }
  const token = detectTypedMention(lastDraftValue, next, caret);
  if (token) openMentionAt(token.start, token.caret);
}

function onBeforeInput(): void {
  if (composing) return;
  const el = textareaEl.value;
  if (!el) return;
  pendingEdit = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
}

function onCompositionStart(): void {
  composing = true;
  pendingEdit = null;
  const el = textareaEl.value;
  compositionEdit = el
    ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
    : { start: 0, end: lastDraftValue.length };
}

function onCompositionEnd(): void {
  composing = false;
  const el = textareaEl.value;
  if (!el) return;
  const next = el.value;
  const edit = compositionEdit ?? { start: 0, end: lastDraftValue.length };
  compositionEdit = null;
  pendingEdit = null;
  applySpanUpdate(lastDraftValue, next, edit);
  handleMentionTextChange(next, el.selectionStart ?? next.length);
  lastDraftValue = next;
}

function onMentionCaretMaybeMoved(): void {
  if (composing) return;
  if (mention.open) {
    const el = textareaEl.value;
    if (!el) return;
    if (el.selectionStart !== el.selectionEnd || (el.selectionStart ?? 0) !== mention.caret) closeMention();
  }
  normalizeSelectionNow();
}

function onInputScroll(): void {
  inputScrollTop.value = textareaEl.value?.scrollTop ?? 0;
}

function onInputDoubleClick(): void {
  const el = textareaEl.value;
  if (!el) return;
  const span = mentionSpanAt(el.value, props.conv.mentionSpans ?? [], el.selectionStart ?? 0);
  if (!span) return;
  const unit = mentionUnitRange(el.value, span);
  el.setSelectionRange(unit.start, unit.end);
}

function scrollActiveMentionIntoView(): void {
  void nextTick(() => {
    const active = mentionListEl.value?.querySelector<HTMLElement>(`[data-index="${mention.activeIndex}"]`);
    active?.scrollIntoView({ block: "nearest" });
  });
}

function focusTextarea(): void {
  void nextTick(() => textareaEl.value?.focus());
}

function selectMention(item: AiWorkspaceAttachmentFile): void {
  const el = textareaEl.value;
  const root = mention.root;
  const token: MentionToken = { start: mention.start, caret: mention.caret, query: mention.query };
  const currentRoot = workspaceRootForTab(props.conv.tabId);
  if (!el || !root || currentRoot !== root) {
    closeMention();
    return;
  }
  // 列表可能在状态更新前被快速重复点击，选择入口仍需再次阻止同一路径插入。
  if (mentionedPaths.value.has(item.path)) {
    closeMention();
    focusTextarea();
    return;
  }
  closeMention();
  const allowed =
    item.kind === "image"
      ? validateWorkspaceImage(props.conv.tabId, item.size)
      : validateWorkspaceAttachment(props.conv.tabId, { path: item.path, kind: item.kind, size: item.size });
  if (!allowed) {
    focusTextarea();
    return;
  }
  const fileName = splitMentionPath(item.path).name;
  const imageId = item.kind === "image" ? newAgentImageId() : null;
  const spanId = newMentionSpanId();
  const target: MentionSpanTarget =
    item.kind === "image"
      ? { kind: "image", id: imageId!, path: item.path }
      : { kind: "file", name: item.path };
  const insertion = insertMentionReference(el.value, token, fileName);
  pendingEdit = { start: token.start, end: token.caret };
  el.value = insertion.value;
  el.setSelectionRange(insertion.caret, insertion.caret);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  const span: MentionSpan = { id: spanId, start: token.start, end: token.start + 1 + fileName.length, target };
  props.conv.mentionSpans = normalizeMentionSpans(el.value, [...(props.conv.mentionSpans ?? []), span]);
  focusTextarea();
  const startedConv = props.conv;
  const isCancelled = () =>
    props.conv !== startedConv || !(props.conv.mentionSpans ?? []).some((item) => item.id === spanId);
  const handleOutcome = (outcome: { ok: boolean; cancelled?: boolean }) => {
    if (!outcome.ok && !outcome.cancelled) rollbackMentionSpan(startedConv, spanId);
  };
  if (item.kind === "image") {
    void attachWorkspaceImage(
      props.conv.tabId,
      root,
      { path: item.path, size: item.size },
      { id: imageId!, isCancelled },
    )
      .then(handleOutcome)
      .catch(() => rollbackMentionSpan(startedConv, spanId));
  } else {
    void attachWorkspaceFile(
      props.conv.tabId,
      root,
      { path: item.path, kind: item.kind, size: item.size },
      { isCancelled },
    )
      .then(handleOutcome)
      .catch(() => rollbackMentionSpan(startedConv, spanId));
  }
}

watch(
  workspaceRoot,
  (root, previous) => {
    if (root !== previous) {
      closeMention();
      void refreshDesignSpec(props.conv.tabId);
    }
  },
  { immediate: true },
);

function resizeTextarea(): void {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  inputScrollTop.value = el.scrollTop;
}

function focus(): void {
  void nextTick(() => textareaEl.value?.focus());
}

defineExpose({ focus });

onMounted(() => resizeTextarea());

onBeforeUnmount(() => {
  dragOver.value = false;
  closeMention();
});

watch(
  () => props.conv.draft,
  (value) => {
    resizeTextarea();
    if (composing || value === lastDraftValue) return;
    // 非组件内部输入（如示例覆盖 / 新建会话清空草稿）按整段替换处理，旧 token 全部丢弃并移除附件。
    applySpanUpdate(lastDraftValue, value, { start: 0, end: lastDraftValue.length });
    lastDraftValue = value;
  },
  { flush: "post" },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (mention.open) {
    const items = mentionFiltered.value;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) {
        mention.activeIndex = moveMentionActive(
          mention.activeIndex,
          event.key === "ArrowDown" ? 1 : -1,
          items.length,
        );
        scrollActiveMentionIntoView();
      }
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const item = items[mention.activeIndex];
      if (item) selectMention(item);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMention();
      return;
    }
  }
  if (
    !mention.open &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight")
  ) {
    const el = textareaEl.value;
    if (el && el.selectionStart === el.selectionEnd) {
      const target = mentionArrowTarget(
        el.value,
        props.conv.mentionSpans ?? [],
        el.selectionStart ?? 0,
        event.key === "ArrowLeft" ? -1 : 1,
      );
      if (target !== null) {
        event.preventDefault();
        el.setSelectionRange(target, target);
        return;
      }
    }
  }
  if (!mention.open && (event.key === "Backspace" || event.key === "Delete")) {
    const el = textareaEl.value;
    if (el && el.selectionStart === el.selectionEnd) {
      const range = mentionDeleteRange(
        el.value,
        props.conv.mentionSpans ?? [],
        el.selectionStart ?? 0,
        event.key,
      );
      if (range) {
        event.preventDefault();
        pendingEdit = { start: range.start, end: range.end };
        el.value = el.value.slice(0, range.start) + el.value.slice(range.end);
        el.setSelectionRange(range.caret, range.caret);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
    }
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    emit("send");
  }
}

function onDraftInput(event: Event): void {
  const el = event.target as HTMLTextAreaElement;
  const next = el.value;
  if (!composing) {
    const edit = pendingEdit ?? { start: 0, end: lastDraftValue.length };
    pendingEdit = null;
    applySpanUpdate(lastDraftValue, next, edit);
  }
  emit("draft-input", next);
  resizeTextarea();
  if (composing) return;
  handleMentionTextChange(next, el.selectionStart ?? next.length);
  lastDraftValue = next;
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
      pendingEdit = { start: selection.start, end: selection.end };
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
  const target = (props.conv.mentionSpans ?? []).find(
    (span) => span.target.kind === "image" && span.target.id === id,
  )?.target;
  if (target) removeTokensByTarget(target);
  emit("remove-attachment", id);
}

function onRemoveTextFile(id: string): void {
  const file = filesForTab(props.conv.tabId).find((item) => item.id === id);
  if (file) removeTokensByTarget({ kind: "file", name: file.name });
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

      <div v-if="mention.open" class="mention-popup" role="listbox" :aria-label="t('ai.mention.listLabel')">
        <div v-if="mentionHint" class="mention-hint">{{ mentionHint }}</div>
        <div v-else ref="mentionListEl" class="mention-list">
          <button
            v-for="(file, index) in mentionFiltered"
            :key="file.path"
            class="mention-item"
            :class="{ active: index === mention.activeIndex }"
            type="button"
            role="option"
            :aria-selected="index === mention.activeIndex"
            :data-index="index"
            @mousedown.prevent
            @mouseenter="mention.activeIndex = index"
            @click="selectMention(file)"
          >
            <span class="mention-kind">{{ mentionKindBadge(file.kind) }}</span>
            <span class="mention-text">
              <span class="mention-name">{{ splitMentionPath(file.path).name }}</span>
              <span v-if="splitMentionPath(file.path).dir" class="mention-dir">
                {{ splitMentionPath(file.path).dir }}
              </span>
            </span>
          </button>
        </div>
        <div v-if="mentionLimitHint" class="mention-limit">
          {{ t("ai.mention.limit") }}
        </div>
      </div>

      <div class="input-wrap">
        <div class="input-mirror" aria-hidden="true">
          <div class="input-mirror-content" :style="{ transform: `translateY(-${inputScrollTop}px)` }">
            <template v-for="(segment, index) in draftSegments" :key="index">
              <mark
                v-if="segment.mention"
                class="input-mention"
                :class="{ 'tight-left': segment.tightLeft, 'tight-right': segment.tightRight }"
                >{{ segment.text }}</mark
              >
              <template v-else>{{ segment.text }}</template>
            </template>
          </div>
        </div>
        <textarea
          ref="textareaEl"
          :value="conv.draft"
          class="input"
          rows="1"
          :placeholder="placeholder"
          @beforeinput="onBeforeInput"
          @input="onDraftInput"
          @keydown="onKeydown"
          @keyup="onMentionCaretMaybeMoved"
          @click="onMentionCaretMaybeMoved"
          @select="normalizeSelectionNow"
          @dblclick="onInputDoubleClick"
          @scroll="onInputScroll"
          @blur="closeMention"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
        />
      </div>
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
