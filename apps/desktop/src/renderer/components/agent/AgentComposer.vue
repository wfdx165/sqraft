<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { AiModelInfo, AiWorkspaceAttachmentFile } from "../../../shared/ipc";
import type { AgentConversation, AgentImageAttachment } from "../../agent";
import { MAX_AGENT_QUEUE } from "../../agent";
import {
  addAgentImageFiles,
  agentImageFileFromBytes,
  attachWorkspaceImage,
  classifyAgentInputFiles,
  newAgentImageId,
  restoreCopiedAgentImage,
  validateWorkspaceImage,
} from "../../agent-input";
import {
  attachAgentFiles,
  attachWorkspaceFile,
  designSpecUi,
  filesForTab,
  isParsingAttachments,
  parsingAttachmentIds,
  refreshDesignSpec,
  restoreAttachmentStateForTab,
  restoreCopiedFileAttachment,
  validateWorkspaceAttachment,
  workspaceRootForTab,
  type AgentFileAttachment,
} from "../../agent-files";
import {
  detectTypedMention,
  filterMentionFiles,
  mentionArrowTarget,
  mentionDeleteRange,
  mentionKindBadge,
  mentionSpanAt,
  mentionTargetsEqual,
  mentionUnitRange,
  mentionedWorkspacePaths,
  moveMentionActive,
  newMentionSpanId,
  normalizeMentionSelection,
  normalizeMentionSpans,
  refreshMentionToken,
  splitMentionPath,
  type MentionSpan,
  type MentionSpanTarget,
} from "../../agent-mention";
import {
  chipLabel,
  chipTarget,
  findChipById,
  getEditorCaret,
  getEditorSelection,
  insertChipAtOffsets,
  insertPlainText,
  mergeSnapshotFiles,
  removeChipFromDom,
  renderEditorDom,
  serializeEditorDom,
  serializeSelectedFragment,
  setEditorSelection,
  type ChipClipboardPayload,
  type ChipClipboardSegment,
} from "../../agent-editor";
import {
  matchAgentClipboardSnapshot,
  registerAgentEditorPasteHandler,
  rememberAgentClipboardSnapshot,
} from "../../agent-editor-clipboard";
import { selectedAgentNode } from "../../agent-node-context";
import { isAcceptedAgentImage } from "../../agent-images";
import { AI_DOCUMENT_ACCEPT, AI_TEXT_ACCEPT } from "../../../shared/ai-files";
import { classifyAgentPaste } from "../../agent-panel-interactions";
import { docStore, ui } from "../../store";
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

const editorEl = ref<HTMLDivElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const mentionListEl = ref<HTMLElement | null>(null);
const dragOver = ref(false);
const designSpec = computed(() => designSpecUi[props.conv.tabId] ?? null);
const workspaceRoot = computed(() => workspaceRootForTab(props.conv.tabId));
const parsingAttachments = computed(() => isParsingAttachments(props.conv.tabId));

const selectedNode = computed(() => selectedAgentNode(docStore.doc.nodes, ui.selection));
const nodeContext = computed(() =>
  props.conv.nodeContextDismissed ? null : selectedNode.value,
);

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

interface EditorSnapshot {
  draft: string;
  spans: MentionSpan[];
  files: AgentFileAttachment[];
  images: AgentImageAttachment[];
  caret: number;
}

const MAX_UNDO = 100;
let composing = false;
let lastDraftValue = props.conv.draft;
let currentSnapshot: EditorSnapshot | null = null;
let undoStack: EditorSnapshot[] = [];
let redoStack: EditorSnapshot[] = [];

function closeMention(): void {
  if (!mention.open) return;
  mention.open = false;
  mention.requestSeq += 1;
  mention.loading = false;
  mention.files = [];
  mention.activeIndex = 0;
}

function hasSpanForTarget(spans: readonly MentionSpan[], target: MentionSpanTarget): boolean {
  return spans.some((span) => mentionTargetsEqual(span.target, target));
}

function attachmentForTarget(target: MentionSpanTarget): AgentFileAttachment | AgentImageAttachment | null {
  if (target.kind === "image") {
    return props.conv.attachments.find((image) => image.id === target.id) ?? null;
  }
  const files = filesForTab(props.conv.tabId);
  return (
    files.find((file) => file.name === target.name && !file.injected && !file.queuedFor) ??
    files.find((file) => file.name === target.name) ??
    null
  );
}

function removeAttachmentForSpan(span: MentionSpan): void {
  const target = span.target;
  if (target.kind === "image") {
    emit("remove-attachment", target.id);
    return;
  }
  const file = filesForTab(props.conv.tabId).find(
    (item) => item.name === target.name && !item.injected && !item.queuedFor,
  );
  if (file) removeAgentFile(props.conv.tabId, file.id);
}

function syncChipStates(): void {
  const el = editorEl.value;
  if (!el) return;
  for (const chip of Array.from(el.querySelectorAll<HTMLElement>(".mention-chip"))) {
    const target = chipTarget(chip);
    if (!target) continue;
    const label = chipLabel(chip);
    const labelEl = chip.querySelector<HTMLElement>(".mention-chip-label");
    if (labelEl && labelEl.textContent !== label) labelEl.textContent = label;
    const metaEl = chip.querySelector<HTMLElement>(".mention-chip-meta");
    let meta = "";
    let title = label;
    let parsing = false;
    if (target.kind === "image") {
      const image = attachmentForTarget(target);
      if (image && "width" in image) title = `${label} · ${image.width}×${image.height}`;
    } else {
      const file = attachmentForTarget(target);
      if (file && "status" in file) {
        const metaParts = [file.kind.toUpperCase()];
        if (file.status === "parsing") {
          parsing = true;
          meta = ` · ${t("ai.input.fileParsing")}`;
          metaParts.push(t("ai.input.fileParsing"));
        } else {
          if (typeof file.pages === "number") {
            metaParts.push(t("ai.input.attachmentPages", { pages: file.pages }));
          }
          if (file.truncated === true) {
            metaParts.push(t("ai.input.attachmentTruncated"));
            meta = ` · ${t("ai.input.attachmentTruncated")}`;
          } else if (typeof file.pages === "number") {
            meta = ` · ${file.pages}P`;
          }
        }
        title = `${label} · ${metaParts.join(" · ")}`;
      }
    }
    chip.classList.toggle("parsing", parsing);
    chip.classList.toggle("invalid", !attachmentForTarget(target));
    chip.title = title;
    if (metaEl) metaEl.textContent = meta;
  }
}

function updateEditorEmptyClass(): void {
  const el = editorEl.value;
  if (!el) return;
  const empty = serializeEditorDom(el).text.length === 0;
  el.classList.toggle("is-empty", empty);
}

function captureSnapshot(): EditorSnapshot {
  const el = editorEl.value;
  const serialized = el
    ? serializeEditorDom(el)
    : { text: props.conv.draft, spans: props.conv.mentionSpans ?? [] };
  return {
    draft: serialized.text,
    spans: serialized.spans.map((span) => ({ ...span, target: { ...span.target } })),
    files: filesForTab(props.conv.tabId).map((file) => ({ ...file })),
    images: props.conv.attachments.map((image) => ({ ...image })),
    caret: el ? getEditorCaret(el) : serialized.text.length,
  };
}

function pushUndoCurrent(): void {
  if (!currentSnapshot) return;
  undoStack.push(currentSnapshot);
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
}

function purgeFileFromSnapshots(fileId: string): void {
  const strip = (snapshot: EditorSnapshot) => {
    snapshot.files = snapshot.files.filter((file) => file.id !== fileId);
  };
  for (const snapshot of undoStack) strip(snapshot);
  for (const snapshot of redoStack) strip(snapshot);
  if (currentSnapshot) strip(currentSnapshot);
}

function refreshSnapshotsAfterAttachmentChange(): void {
  const liveFiles = filesForTab(props.conv.tabId);
  const liveImages = props.conv.attachments;
  const liveIds = new Set(liveFiles.map((file) => file.id));
  const activeParsing = new Set(parsingAttachmentIds(props.conv.tabId));
  const isDeadParsing = (file: AgentFileAttachment): boolean =>
    file.status === "parsing" && !liveIds.has(file.id) && !activeParsing.has(file.id);
  if (currentSnapshot) {
    currentSnapshot.files = liveFiles.map((file) => ({ ...file }));
    currentSnapshot.images = liveImages.map((image) => ({ ...image }));
  }
  const patchExisting = (snapshot: EditorSnapshot) => {
    snapshot.files = snapshot.files
      .filter((file) => !isDeadParsing(file))
      .map((file) => liveFiles.find((item) => item.id === file.id) ?? file);
    snapshot.images = snapshot.images.map((image) => liveImages.find((item) => item.id === image.id) ?? image);
  };
  for (const snapshot of undoStack) patchExisting(snapshot);
  for (const snapshot of redoStack) patchExisting(snapshot);
}

function handleMentionTextChange(prevDraft: string, next: string, caret: number): void {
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
  const token = detectTypedMention(prevDraft, next, caret);
  if (token) openMentionAt(token.start, token.caret);
}

function syncFromDom(options: { pushUndo?: boolean; detectMention?: boolean } = {}): void {
  const el = editorEl.value;
  if (!el) return;
  const prevDraft = lastDraftValue;
  const prevSpans = props.conv.mentionSpans ?? [];
  const serialized = serializeEditorDom(el);
  const spans = normalizeMentionSpans(serialized.text, serialized.spans);
  if (options.pushUndo !== false) pushUndoCurrent();
  props.conv.mentionSpans = spans;
  lastDraftValue = serialized.text;
  emit("draft-input", serialized.text);
  for (const removed of prevSpans) {
    if (!spans.some((span) => span.id === removed.id)) {
      if (!hasSpanForTarget(spans, removed.target)) removeAttachmentForSpan(removed);
    }
  }
  syncChipStates();
  updateEditorEmptyClass();
  currentSnapshot = captureSnapshot();
  if (!composing && options.detectMention !== false) {
    const selection = getEditorSelection(el);
    handleMentionTextChange(prevDraft, serialized.text, selection ? selection.end : serialized.text.length);
  }
}

function applySnapshot(snapshot: EditorSnapshot): void {
  const el = editorEl.value;
  if (!el) return;
  const mergedFiles = mergeSnapshotFiles(
    snapshot.files,
    filesForTab(props.conv.tabId),
    new Set(parsingAttachmentIds(props.conv.tabId)),
  );
  restoreAttachmentStateForTab(props.conv.tabId, mergedFiles);
  props.conv.attachments = snapshot.images.map((image) => ({ ...image }));
  renderEditorDom(el, snapshot.draft, snapshot.spans);
  props.conv.mentionSpans = normalizeMentionSpans(snapshot.draft, snapshot.spans);
  lastDraftValue = snapshot.draft;
  emit("draft-input", snapshot.draft);
  syncChipStates();
  updateEditorEmptyClass();
  closeMention();
  setEditorSelection(el, Math.max(0, Math.min(snapshot.caret, serializeEditorDom(el).text.length)));
  currentSnapshot = captureSnapshot();
}

function undoEditor(): void {
  if (composing || !currentSnapshot) return;
  const previous = undoStack.pop();
  if (!previous) return;
  redoStack.push(currentSnapshot);
  applySnapshot(previous);
}

function redoEditor(): void {
  if (composing || !currentSnapshot) return;
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(currentSnapshot);
  applySnapshot(next);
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

function scrollActiveMentionIntoView(): void {
  void nextTick(() => {
    const active = mentionListEl.value?.querySelector<HTMLElement>(`[data-index="${mention.activeIndex}"]`);
    active?.scrollIntoView({ block: "nearest" });
  });
}

function focusEditor(): void {
  void nextTick(() => {
    const el = editorEl.value;
    if (!el) return;
    el.focus();
    if (!getEditorSelection(el)) {
      const end = serializeEditorDom(el).text.length;
      setEditorSelection(el, end);
    }
  });
}

function focus(): void {
  focusEditor();
}

defineExpose({ focus });

function normalizeEditorSelectionNow(): void {
  const el = editorEl.value;
  if (!el || composing) return;
  const selection = getEditorSelection(el);
  if (!selection) return;
  if (
    mention.open &&
    (selection.start !== selection.end || selection.end !== mention.caret)
  ) {
    closeMention();
  }
  const serialized = serializeEditorDom(el);
  const normalized = normalizeMentionSelection(
    serialized.text,
    serialized.spans,
    selection.start,
    selection.end,
  );
  if (normalized.start !== selection.start || normalized.end !== selection.end) {
    setEditorSelection(el, normalized.start, normalized.end);
  }
}

function onEditorInput(event: InputEvent): void {
  if (composing || event.isComposing) return;
  syncFromDom({ pushUndo: true, detectMention: true });
}

function onCompositionStart(): void {
  composing = true;
}

function onCompositionEnd(): void {
  const before = currentSnapshot;
  composing = false;
  if (before) {
    undoStack.push(before);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
  }
  syncFromDom({ pushUndo: false, detectMention: true });
}

function onEditorClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  const removeButton = target?.closest<HTMLElement>("[data-chip-remove]");
  if (removeButton) {
    event.preventDefault();
    event.stopPropagation();
    const chip = removeButton.closest<HTMLElement>(".mention-chip");
    if (chip) removeChipByUser(chip);
    return;
  }
  normalizeEditorSelectionNow();
}

function onEditorDoubleClick(): void {
  const el = editorEl.value;
  if (!el) return;
  const selection = getEditorSelection(el);
  if (!selection) return;
  const serialized = serializeEditorDom(el);
  const span = mentionSpanAt(serialized.text, serialized.spans, selection.end);
  if (!span) return;
  const unit = mentionUnitRange(serialized.text, span);
  setEditorSelection(el, unit.start, unit.end);
}

function removeChipByUser(chip: HTMLElement): void {
  const el = editorEl.value;
  if (!el) return;
  pushUndoCurrent();
  const offset = removeChipFromDom(chip, true);
  setEditorSelection(el, Math.min(offset, serializeEditorDom(el).text.length));
  syncFromDom({ pushUndo: false, detectMention: false });
  focusEditor();
}

function removeChipForFailedAttachment(fileId: string): void {
  const el = editorEl.value;
  if (!el) return;
  purgeFileFromSnapshots(fileId);
  const chip = findChipById(el, fileId);
  if (!chip) return;
  const offset = removeChipFromDom(chip, true);
  setEditorSelection(el, Math.min(offset, serializeEditorDom(el).text.length));
  syncFromDom({ pushUndo: false, detectMention: false });
}

function insertFileChipForPlaceholder(file: AgentFileAttachment): void {
  const el = editorEl.value;
  if (!el) return;
  const serialized = serializeEditorDom(el);
  const selection = getEditorSelection(el) ?? {
    start: serialized.text.length,
    end: serialized.text.length,
  };
  pushUndoCurrent();
  insertChipAtOffsets(
    el,
    selection.start,
    selection.end,
    `@${file.name}`,
    file.id,
    { kind: "file", name: file.name },
    true,
  );
  syncFromDom({ pushUndo: false, detectMention: false });
}

function rollbackMentionSpan(conv: AgentConversation, spanId: string): void {
  if (props.conv !== conv) return;
  const el = editorEl.value;
  if (!el) return;
  const chip = findChipById(el, spanId);
  if (!chip) return;
  const offset = removeChipFromDom(chip, true);
  setEditorSelection(el, Math.min(offset, serializeEditorDom(el).text.length));
  syncFromDom({ pushUndo: false, detectMention: false });
}

function insertTextAtSelection(
  text: string,
  detectMention: boolean,
  selection?: { start: number; end: number },
): void {
  const el = editorEl.value;
  if (!el || !text) return;
  const serialized = serializeEditorDom(el);
  const range = selection ?? getEditorSelection(el) ?? {
    start: serialized.text.length,
    end: serialized.text.length,
  };
  pushUndoCurrent();
  insertPlainText(el, text, range);
  syncFromDom({ pushUndo: false, detectMention });
}

function selectMention(item: AiWorkspaceAttachmentFile): void {
  const el = editorEl.value;
  const root = mention.root;
  const token = { start: mention.start, caret: mention.caret, query: mention.query };
  const currentRoot = workspaceRootForTab(props.conv.tabId);
  if (!el || !root || currentRoot !== root) {
    closeMention();
    return;
  }
  if (mentionedPaths.value.has(item.path)) {
    closeMention();
    focusEditor();
    return;
  }
  closeMention();
  const allowed =
    item.kind === "image"
      ? validateWorkspaceImage(props.conv.tabId, item.size)
      : validateWorkspaceAttachment(props.conv.tabId, { path: item.path, kind: item.kind, size: item.size });
  if (!allowed) {
    focusEditor();
    return;
  }
  const fileName = splitMentionPath(item.path).name;
  const imageId = item.kind === "image" ? newAgentImageId() : null;
  const spanId = newMentionSpanId();
  const target: MentionSpanTarget =
    item.kind === "image"
      ? { kind: "image", id: imageId!, path: item.path }
      : { kind: "file", name: item.path };
  pushUndoCurrent();
  insertChipAtOffsets(el, token.start, token.caret, `@${fileName}`, spanId, target, true);
  syncFromDom({ pushUndo: false, detectMention: false });
  focusEditor();
  const startedConv = props.conv;
  const isCancelled = () =>
    props.conv !== startedConv || !(props.conv.mentionSpans ?? []).some((span) => span.id === spanId);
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

function onEditorKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      if (event.shiftKey) redoEditor();
      else undoEditor();
      return;
    }
    if (key === "y") {
      event.preventDefault();
      redoEditor();
      return;
    }
  }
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
  const el = editorEl.value;
  if (!el) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    emit("send");
    return;
  }
  if (event.key === "Enter" && event.shiftKey) {
    event.preventDefault();
    pushUndoCurrent();
    insertPlainText(el, "\n");
    syncFromDom({ pushUndo: false, detectMention: false });
    return;
  }
  if (
    !mention.open &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight")
  ) {
    const selection = getEditorSelection(el);
    if (selection && selection.start === selection.end) {
      const serialized = serializeEditorDom(el);
      const target = mentionArrowTarget(
        serialized.text,
        serialized.spans,
        selection.start,
        event.key === "ArrowLeft" ? -1 : 1,
      );
      if (target !== null) {
        event.preventDefault();
        setEditorSelection(el, target);
        return;
      }
    }
  }
  if (!mention.open && (event.key === "Backspace" || event.key === "Delete")) {
    const selection = getEditorSelection(el);
    if (selection && selection.start === selection.end) {
      const serialized = serializeEditorDom(el);
      const range = mentionDeleteRange(
        serialized.text,
        serialized.spans,
        selection.start,
        event.key,
      );
      if (range) {
        event.preventDefault();
        pushUndoCurrent();
        setEditorSelection(el, range.start, range.end);
        const domSelection = el.ownerDocument.defaultView?.getSelection();
        domSelection?.getRangeAt(0)?.deleteContents();
        setEditorSelection(el, range.caret);
        syncFromDom({ pushUndo: false, detectMention: false });
        return;
      }
    }
  }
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
  if (attachments.length > 0) {
    const el = editorEl.value;
    if (el && !getEditorSelection(el)) {
      const end = serializeEditorDom(el).text.length;
      setEditorSelection(el, end);
    }
    void attachAgentFiles(props.conv.tabId, attachments, {
      onPlaceholder: (file) => insertFileChipForPlaceholder(file),
      onFailed: (id) => removeChipForFailedAttachment(id),
    });
  }
  if (grouped.legacyOffice.length > 0) showToast(t("ai.input.legacyOfficeUnsupported"), "error");
  if (grouped.unsupported.length > 0) showToast(t("ai.input.fileUnsupported"), "error");
}

function buildClipboardPayload(el: HTMLElement): ChipClipboardPayload | null {
  const fragment = serializeSelectedFragment(el);
  if (!fragment || fragment.text.length === 0) return null;
  const spans = normalizeMentionSpans(fragment.text, fragment.spans);
  const segments: ChipClipboardPayload["segments"] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) segments.push({ kind: "text", text: fragment.text.slice(cursor, span.start) });
    const label = fragment.text.slice(span.start, span.end);
    const chip: ChipClipboardSegment = { kind: "chip", label, target: span.target };
    if (span.target.kind === "file") {
      const file = attachmentForTarget(span.target);
      if (file && "status" in file && file.status === "ready") chip.file = { ...file };
    } else {
      const image = props.conv.attachments.find((item) => item.id === span.target.id);
      if (image) chip.image = { ...image };
    }
    segments.push(chip);
    cursor = span.end;
  }
  if (cursor < fragment.text.length) segments.push({ kind: "text", text: fragment.text.slice(cursor) });
  const last = segments.at(-1);
  if (last?.kind === "chip") segments.push({ kind: "text", text: " " });
  return { version: 1, sessionId: props.conv.sessionId, segments };
}

function payloadPlainText(payload: ChipClipboardPayload): string {
  return payload.segments
    .map((segment) => (segment.kind === "text" ? segment.text : segment.label))
    .join("");
}

function rememberCopiedPayload(payload: ChipClipboardPayload): string {
  const plain = payloadPlainText(payload);
  // 完整附件快照只留在渲染层内存，系统剪贴板只写纯文本；同会话 + 文本未变才恢复
  rememberAgentClipboardSnapshot(props.conv.sessionId, payload, plain);
  return plain;
}

function onCopy(event: ClipboardEvent): void {
  const el = editorEl.value;
  if (!el) return;
  const selection = el.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== el) return;
  const payload = buildClipboardPayload(el);
  if (!payload) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const plain = rememberCopiedPayload(payload);
  event.preventDefault();
  clipboard.setData("text/plain", plain);
}

function onCut(event: ClipboardEvent): void {
  const el = editorEl.value;
  if (!el) return;
  const selection = el.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== el) return;
  const payload = buildClipboardPayload(el);
  if (!payload) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const plain = rememberCopiedPayload(payload);
  event.preventDefault();
  clipboard.setData("text/plain", plain);
  const offsets = getEditorSelection(el);
  pushUndoCurrent();
  range.deleteContents();
  if (offsets) setEditorSelection(el, Math.min(offsets.start, serializeEditorDom(el).text.length));
  syncFromDom({ pushUndo: false, detectMention: false });
}

function validTarget(target: unknown): target is MentionSpanTarget {
  if (!target || typeof target !== "object") return false;
  const candidate = target as { kind?: unknown; name?: unknown; id?: unknown; path?: unknown };
  if (candidate.kind === "file") return typeof candidate.name === "string";
  if (candidate.kind === "image") return typeof candidate.id === "string" && typeof candidate.path === "string";
  return false;
}

function insertClipboardPayload(payload: ChipClipboardPayload): void {
  const el = editorEl.value;
  if (!el) return;
  const resolved: Array<{ kind: "text"; text: string } | { kind: "chip"; label: string; target: MentionSpanTarget }> = [];
  for (const segment of payload.segments) {
    if (segment.kind === "text") {
      if (typeof segment.text === "string" && segment.text.length > 0) {
        resolved.push({ kind: "text", text: segment.text });
      }
      continue;
    }
    if (!validTarget(segment.target) || typeof segment.label !== "string") {
      resolved.push({ kind: "text", text: typeof segment.label === "string" ? segment.label : "" });
      continue;
    }
    const target = segment.target;
    let restored = false;
    if (target.kind === "file") {
      const snapshot =
        segment.file && typeof segment.file.content === "string"
          ? segment.file
          : (() => {
              const existing = filesForTab(props.conv.tabId).find(
                (file) => file.name === target.name && !file.injected && !file.queuedFor,
              );
              return existing ? { ...existing } : null;
            })();
      if (snapshot) restored = restoreCopiedFileAttachment(props.conv.tabId, snapshot) !== null;
      else {
        restored = filesForTab(props.conv.tabId).some(
          (file) => file.name === target.name && !file.injected && !file.queuedFor,
        );
      }
    } else {
      if (segment.image) restored = restoreCopiedAgentImage(props.conv.tabId, segment.image);
      else restored = props.conv.attachments.some((image) => image.id === target.id);
    }
    if (restored) {
      resolved.push({ kind: "chip", label: segment.label, target });
    } else {
      resolved.push({ kind: "text", text: segment.label });
    }
  }
  if (resolved.length === 0) return;
  const serialized = serializeEditorDom(el);
  const selection = getEditorSelection(el) ?? {
    start: serialized.text.length,
    end: serialized.text.length,
  };
  pushUndoCurrent();
  let rangeStart = selection.start;
  let rangeEnd = selection.end;
  for (const segment of resolved) {
    if (segment.kind === "text") {
      if (!segment.text) continue;
      rangeStart = insertPlainText(el, segment.text, { start: rangeStart, end: rangeEnd });
      rangeEnd = rangeStart;
    } else {
      const spanId = newMentionSpanId();
      rangeStart = insertChipAtOffsets(el, rangeStart, rangeEnd, segment.label, spanId, segment.target, false);
      rangeEnd = rangeStart;
    }
  }
  syncFromDom({ pushUndo: false, detectMention: false });
  syncChipStates();
}

function onPaste(event: ClipboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".model-search")) return;
  const el = editorEl.value;
  const inEditor =
    !!el && (target === el || (target instanceof Node && el.contains(target)) || el.ownerDocument.activeElement === el);
  const clipboard = event.clipboardData;
  const clipboardText = clipboard?.getData("text/plain") ?? "";
  if (inEditor && clipboard) {
    const payload = matchAgentClipboardSnapshot(props.conv.sessionId, clipboardText);
    if (payload) {
      event.preventDefault();
      insertClipboardPayload(payload);
      return;
    }
  }
  const imageFiles = Array.from(clipboard?.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  for (const file of Array.from(clipboard?.files ?? [])) {
    if (isAcceptedAgentImage(file) && !imageFiles.includes(file)) imageFiles.push(file);
  }
  const text = clipboardText;
  const kind = classifyAgentPaste({
    types: Array.from(clipboard?.types ?? []),
    imageFiles,
    fileCount: clipboard?.files?.length ?? 0,
    text,
  });
  if (kind.kind === "text") {
    if (!inEditor || !el) return;
    event.preventDefault();
    insertTextAtSelection(text, true);
    return;
  }
  const savedSelection = inEditor && el ? getEditorSelection(el) : null;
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
    if (text && inEditor && el) {
      insertTextAtSelection(text, true, savedSelection ?? undefined);
    }
  })();
}

function onDragOver(event: DragEvent): void {
  // 接管输入区内的所有拖放：文件显示高亮，文本只按纯文本落进编辑器，杜绝浏览器默认的富文本/HTML 插入
  event.preventDefault();
  dragOver.value = event.dataTransfer?.types.includes("Files") === true;
}

function onDragLeave(event: DragEvent): void {
  if (event.currentTarget === event.target) dragOver.value = false;
}

function onDrop(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();
  dragOver.value = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length > 0) {
    addFiles(files);
    return;
  }
  const text = event.dataTransfer?.getData("text/plain") ?? "";
  if (!text) return;
  const el = editorEl.value;
  if (!el) return;
  const serialized = serializeEditorDom(el);
  const selection = getEditorSelection(el) ?? {
    start: serialized.text.length,
    end: serialized.text.length,
  };
  insertTextAtSelection(text, false, selection);
}

function onSelectModel(key: string): void {
  emit("select-model", key);
}

function onRemoveAttachment(id: string): void {
  const el = editorEl.value;
  const chips = el
    ? Array.from(el.querySelectorAll<HTMLElement>(".mention-chip")).filter((chip) => {
        const target = chipTarget(chip);
        return target?.kind === "image" && target.id === id;
      })
    : [];
  if (chips.length > 0) {
    pushUndoCurrent();
    let firstOffset: number | null = null;
    for (const chip of chips) {
      const offset = removeChipFromDom(chip, true);
      if (firstOffset === null) firstOffset = offset;
    }
    if (el && firstOffset !== null) {
      setEditorSelection(el, Math.min(firstOffset, serializeEditorDom(el).text.length));
    }
    syncFromDom({ pushUndo: false, detectMention: false });
  }
  emit("remove-attachment", id);
}

function dismissNodeContext(): void {
  props.conv.nodeContextDismissed = true;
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

function renderEditorFromConv(): void {
  const el = editorEl.value;
  if (el) {
    renderEditorDom(el, props.conv.draft, props.conv.mentionSpans ?? []);
    props.conv.mentionSpans = normalizeMentionSpans(props.conv.draft, props.conv.mentionSpans ?? []);
  }
  lastDraftValue = props.conv.draft;
  closeMention();
  undoStack = [];
  redoStack = [];
  syncChipStates();
  updateEditorEmptyClass();
  currentSnapshot = captureSnapshot();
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

watch(
  () => props.conv.draft,
  (value) => {
    if (composing || value === lastDraftValue) return;
    renderEditorFromConv();
  },
  { flush: "post" },
);

watch(
  () => props.conv,
  () => {
    renderEditorFromConv();
  },
  { flush: "post" },
);

watch(
  [() => filesForTab(props.conv.tabId), () => props.conv.attachments],
  () => {
    syncChipStates();
    refreshSnapshotsAfterAttachmentChange();
  },
  { deep: true, flush: "post" },
);

let unregisterPasteHandler: (() => void) | null = null;

function registerPasteBridge(): void {
  const el = editorEl.value;
  if (!el) return;
  unregisterPasteHandler?.();
  unregisterPasteHandler = registerAgentEditorPasteHandler(el, {
    sessionId: () => props.conv.sessionId,
    pastePayload: (payload) => insertClipboardPayload(payload),
    pasteText: (text) => insertTextAtSelection(text, true),
  });
}

onMounted(() => {
  renderEditorFromConv();
  updateEditorEmptyClass();
  registerPasteBridge();
});

onBeforeUnmount(() => {
  dragOver.value = false;
  closeMention();
  unregisterPasteHandler?.();
  unregisterPasteHandler = null;
});
</script>

<template>
  <footer class="composer" @copy="onCopy" @cut="onCut" @paste="onPaste">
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

      <div v-if="designSpec || nodeContext" class="file-context">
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
          v-if="nodeContext"
          class="node-chip"
          :title="`${nodeContext.type} · ${nodeContext.id}`"
        >
          <span class="node-chip-kind">{{ nodeContext.type }}</span>
          <span class="node-chip-name">{{ nodeContext.name }}</span>
          <span class="node-chip-id">{{ nodeContext.id }}</span>
          <button type="button" :aria-label="t('ai.input.remove')" @mousedown.prevent @click="dismissNodeContext">✕</button>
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
        <div
          ref="editorEl"
          class="input input-editor"
          contenteditable="true"
          role="textbox"
          aria-multiline="true"
          :aria-label="placeholder"
          :data-placeholder="placeholder"
          spellcheck="false"
          autocapitalize="off"
          @input="onEditorInput"
          @keydown="onEditorKeydown"
          @keyup="normalizeEditorSelectionNow"
          @click="onEditorClick"
          @mouseup="normalizeEditorSelectionNow"
          @dblclick="onEditorDoubleClick"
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
