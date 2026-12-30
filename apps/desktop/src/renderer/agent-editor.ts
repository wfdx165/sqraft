/**
 * Agent contenteditable 输入框的 DOM <-> 纯文本序列化与选区工具：
 * - 正文 = 普通文本节点 + `contenteditable="false"` 的原子 mention chip；
 * - 序列化输出仍与 `conv.draft` 纯文本 / `conv.mentionSpans` 完全兼容；
 * - 所有选区偏移均指「序列化后的纯文本」偏移，便于复用 @ 触发与弹层替换逻辑。
 */
import type { AgentFileAttachment } from "./agent-files";
import type { AgentImageAttachment } from "./agent";
import type { MentionSpan, MentionSpanTarget } from "./agent-mention";
import { mentionTargetsEqual } from "./agent-mention";

export interface ChipClipboardSegment {
  kind: "chip";
  label: string;
  target: MentionSpanTarget;
  /** 文件附件快照（文本 / 文档；优先当前会话内按目标查找，找不到时从剪贴板恢复） */
  file?: AgentFileAttachment;
  /** 图片附件快照（@ 工作区图片） */
  image?: AgentImageAttachment;
}

export interface ChipClipboardPayload {
  version: 1;
  /** 来源会话 ID：只在同一会话内恢复 chip 与附件，跨标签 / 新会话降级为纯文本 */
  sessionId: string;
  segments: Array<{ kind: "text"; text: string } | ChipClipboardSegment>;
}

export interface SerializedEditor {
  text: string;
  spans: MentionSpan[];
}

export function isMentionChip(node: Node | null | undefined): boolean {
  return (
    node?.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).classList.contains("mention-chip") &&
    typeof (node as HTMLElement).dataset.mentionId === "string"
  );
}

export function chipLabel(chip: HTMLElement): string {
  return chip.dataset.label ?? "";
}

export function chipTarget(chip: HTMLElement): MentionSpanTarget | null {
  const raw = chip.dataset.target;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as MentionSpanTarget;
    if (parsed?.kind === "file" && typeof parsed.name === "string") return parsed;
    if (parsed?.kind === "image" && typeof parsed.id === "string" && typeof parsed.path === "string") {
      return parsed;
    }
  } catch {
    // 损坏的 dataset 按普通文本处理
  }
  return null;
}

export function createMentionChipElement(doc: Document, label: string, span: MentionSpan): HTMLElement {
  const chip = doc.createElement("span");
  chip.className = "mention-chip";
  chip.contentEditable = "false";
  chip.dataset.mentionId = span.id;
  chip.dataset.target = JSON.stringify(span.target);
  chip.dataset.label = label;
  chip.setAttribute("spellcheck", "false");
  chip.title = label;
  const labelEl = doc.createElement("span");
  labelEl.className = "mention-chip-label";
  labelEl.textContent = label;
  const meta = doc.createElement("span");
  meta.className = "mention-chip-meta";
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.className = "mention-chip-remove";
  remove.dataset.chipRemove = "true";
  remove.contentEditable = "false";
  remove.tabIndex = -1;
  remove.textContent = "×";
  chip.append(labelEl, meta, remove);
  return chip;
}

/** 用纯文本 + spans 重建整个输入框 DOM（光标由调用方另行恢复）。 */
export function renderEditorDom(root: HTMLElement, text: string, spans: readonly MentionSpan[]): void {
  const doc = root.ownerDocument;
  root.textContent = "";
  let cursor = 0;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  for (const span of sorted) {
    const start = Math.max(0, Math.min(text.length, span.start));
    const end = Math.max(start, Math.min(text.length, span.end));
    if (end - start < 2 || text[start] !== "@") continue;
    if (start < cursor) continue;
    const label = text.slice(start, end);
    if (start > cursor) root.append(doc.createTextNode(text.slice(cursor, start)));
    root.append(createMentionChipElement(doc, label, { ...span, start, end }));
    cursor = end;
  }
  if (cursor < text.length) root.append(doc.createTextNode(text.slice(cursor)));
}

interface EditorTextUnit {
  kind: "text";
  node: Text;
  serialStart: number;
  length: number;
}

interface EditorChipUnit {
  kind: "chip";
  chip: HTMLElement;
  serialStart: number;
  length: number;
}

interface EditorBreakUnit {
  kind: "br";
  node: Element;
  serialStart: number;
  length: 1;
}

interface EditorBlockBreakUnit {
  kind: "block-break";
  parent: Node;
  index: number;
  serialStart: number;
  length: 1;
}

type EditorUnit = EditorTextUnit | EditorChipUnit | EditorBreakUnit | EditorBlockBreakUnit;

interface EditorWalk {
  text: string;
  spans: MentionSpan[];
  units: EditorUnit[];
  textByNode: Map<Text, EditorTextUnit>;
  boundaries: Map<Node, Map<number, number>>;
  chipCount: number;
}

/**
 * 唯一遍历器：序列化、选区偏移测量与偏移定位共用同一套规则
 * （文本节点、原子 chip、BR、DIV/P 块边界隐式换行都计入）。
 */
function collectEditor(root: HTMLElement): EditorWalk {
  const walk: EditorWalk = {
    text: "",
    spans: [],
    units: [],
    textByNode: new Map(),
    boundaries: new Map(),
    chipCount: 0,
  };
  const recordBoundary = (node: Node, offset: number): void => {
    let map = walk.boundaries.get(node);
    if (!map) {
      map = new Map();
      walk.boundaries.set(node, map);
    }
    if (!map.has(offset)) map.set(offset, walk.text.length);
  };
  const visitNode = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      const serialized = raw.replace(/\u00a0/g, " ");
      const unit: EditorTextUnit = {
        kind: "text",
        node: node as Text,
        serialStart: walk.text.length,
        length: serialized.length,
      };
      walk.units.push(unit);
      walk.textByNode.set(node as Text, unit);
      walk.text += serialized;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    if (isMentionChip(element)) {
      walk.chipCount += 1;
      const target = chipTarget(element);
      const label = chipLabel(element);
      if (!target || !label.startsWith("@")) {
        const fallback = element.textContent ?? "";
        walk.units.push({
          kind: "chip",
          chip: element,
          serialStart: walk.text.length,
          length: fallback.length,
        });
        walk.text += fallback;
        return;
      }
      const start = walk.text.length;
      walk.units.push({ kind: "chip", chip: element, serialStart: start, length: label.length });
      walk.spans.push({
        id: element.dataset.mentionId!,
        start,
        end: start + label.length,
        target,
      });
      walk.text += label;
      return;
    }
    const tag = element.tagName;
    if (tag === "BR") {
      walk.units.push({ kind: "br", node: element, serialStart: walk.text.length, length: 1 });
      walk.text += "\n";
      return;
    }
    if ((tag === "DIV" || tag === "P") && walk.text.length > 0 && !walk.text.endsWith("\n")) {
      const parent = element.parentNode ?? root;
      const index = Array.from(parent.childNodes).indexOf(element);
      walk.units.push({
        kind: "block-break",
        parent,
        index,
        serialStart: walk.text.length,
        length: 1,
      });
      walk.text += "\n";
    }
    const children = Array.from(element.childNodes);
    for (let index = 0; index < children.length; index += 1) {
      recordBoundary(element, index);
      visitNode(children[index]!);
    }
    recordBoundary(element, children.length);
  };
  recordBoundary(root, 0);
  const rootChildren = Array.from(root.childNodes);
  for (let index = 0; index < rootChildren.length; index += 1) {
    recordBoundary(root, index);
    visitNode(rootChildren[index]!);
  }
  recordBoundary(root, rootChildren.length);
  return walk;
}

/** DOM -> 纯文本 + spans（chip 原子输出 label，忽略内部按钮文字）。 */
export function serializeEditorDom(root: HTMLElement): SerializedEditor {
  const walk = collectEditor(root);
  if (walk.text === "\n" && walk.spans.length === 0 && walk.chipCount === 0) {
    return { text: "", spans: [] };
  }
  return { text: walk.text, spans: walk.spans };
}

function chipUnitFor(walk: EditorWalk, chip: HTMLElement): EditorChipUnit | null {
  for (const unit of walk.units) {
    if (unit.kind === "chip" && unit.chip === chip) return unit;
  }
  return null;
}

function offsetOfPoint(root: HTMLElement, container: Node, offset: number): number {
  const walk = collectEditor(root);
  // 选区落在 chip 内部（极少见）：按 chip 边界处理
  let ancestor: Node | null = container;
  while (ancestor && ancestor !== root) {
    if (isMentionChip(ancestor)) {
      const unit = chipUnitFor(walk, ancestor as HTMLElement);
      const start = unit?.serialStart ?? 0;
      const length = unit?.length ?? 0;
      return offset >= 1 ? start + length : start;
    }
    ancestor = ancestor.parentNode;
  }
  if (container.nodeType === Node.TEXT_NODE) {
    const unit = walk.textByNode.get(container as Text);
    if (unit) return unit.serialStart + Math.max(0, Math.min(offset, unit.length));
    return 0;
  }
  if (container.nodeType === Node.ELEMENT_NODE) {
    const map = walk.boundaries.get(container);
    if (map) {
      if (map.has(offset)) return map.get(offset)!;
      const clamped = Math.max(0, Math.min(offset, container.childNodes.length));
      if (map.has(clamped)) return map.get(clamped)!;
    }
  }
  return walk.text.length;
}

/** 当前 DOM 选区映射为序列化纯文本偏移；选区不在输入框内返回 null。 */
export function getEditorSelection(root: HTMLElement): { start: number; end: number } | null {
  const selection = root.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) && range.startContainer !== root) return null;
  const start = offsetOfPoint(root, range.startContainer, range.startOffset);
  const end = offsetOfPoint(root, range.endContainer, range.endOffset);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** 输入框内当前光标偏移（折叠时即 caret）。 */
export function getEditorCaret(root: HTMLElement): number {
  const range = getEditorSelection(root);
  if (range) return range.end;
  return serializeEditorDom(root).text.length;
}

interface LocatedPoint {
  node: Node;
  offset: number;
}

function pointBeforeNode(node: Node, root: HTMLElement): LocatedPoint {
  const parent = node.parentNode;
  if (!parent) return { node: root, offset: root.childNodes.length };
  return { node: parent, offset: Array.from(parent.childNodes).findIndex((child) => child === node) };
}

function locateOffset(root: HTMLElement, target: number, preferEnd: boolean): LocatedPoint {
  let remaining = Math.max(0, target);
  const walk = collectEditor(root);
  for (const unit of walk.units) {
    if (remaining <= 0) {
      if (unit.kind === "text") return { node: unit.node, offset: 0 };
      if (unit.kind === "chip") return pointBeforeNode(unit.chip, root);
      if (unit.kind === "br") return pointBeforeNode(unit.node, root);
      return { node: unit.parent, offset: unit.index };
    }
    if (unit.kind === "text") {
      if (remaining <= unit.length) return { node: unit.node, offset: remaining };
      remaining -= unit.length;
      continue;
    }
    if (unit.kind === "chip") {
      if (remaining < unit.length) {
        const parent = unit.chip.parentNode;
        if (!parent) return { node: root, offset: root.childNodes.length };
        const index = Array.from(parent.childNodes).indexOf(unit.chip);
        return { node: parent, offset: preferEnd ? index + 1 : index };
      }
      remaining -= unit.length;
      continue;
    }
    remaining -= unit.length;
  }
  return { node: root, offset: root.childNodes.length };
}

/** 把序列化纯文本偏移还原成 DOM 选区（用于 @ 替换、粘贴、撤销恢复光标）。 */
export function setEditorSelection(
  root: HTMLElement,
  start: number,
  end: number = start,
  preferEnd = false,
): void {
  const win = root.ownerDocument.defaultView;
  const selection = win?.getSelection();
  if (!win || !selection) return;
  const a = locateOffset(root, Math.max(0, start), preferEnd);
  const b = locateOffset(root, Math.max(0, end), preferEnd);
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
  } catch {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 在输入框内的选区位置插入文本；替换选区，返回插入后的光标偏移。 */
export function insertPlainText(root: HTMLElement, text: string, selection?: { start: number; end: number }): number {
  if (selection) setEditorSelection(root, selection.start, selection.end);
  const win = root.ownerDocument.defaultView;
  const current = getEditorSelection(root) ?? { start: serializeEditorDom(root).text.length, end: serializeEditorDom(root).text.length };
  setEditorSelection(root, current.start, current.end);
  const range = win?.getSelection()?.getRangeAt(0);
  if (!range) {
    root.append(root.ownerDocument.createTextNode(text));
    return serializeEditorDom(root).text.length;
  }
  range.deleteContents();
  const normalized = text.replace(/\r\n?/g, "\n");
  const node = root.ownerDocument.createTextNode(normalized);
  range.insertNode(node);
  const caretRange = root.ownerDocument.createRange();
  caretRange.setStart(node, normalized.length);
  caretRange.collapse(true);
  const sel = win?.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(caretRange);
  return current.start + normalized.length;
}

/** 在纯文本偏移区间 [start, end) 插入一个原子 chip + 可选尾部空格，返回空格后的光标偏移。 */
export function insertChipAtOffsets(
  root: HTMLElement,
  start: number,
  end: number,
  label: string,
  spanId: string,
  target: MentionSpanTarget,
  trailingSpace = true,
): number {
  setEditorSelection(root, start, end);
  const win = root.ownerDocument.defaultView;
  const range = win?.getSelection()?.getRangeAt(0);
  if (!range) {
    const chip = createMentionChipElement(root.ownerDocument, label, {
      id: spanId,
      start: 0,
      end: label.length,
      target,
    });
    root.append(chip);
    if (trailingSpace) root.append(root.ownerDocument.createTextNode(" "));
    return serializeEditorDom(root).text.length;
  }
  range.deleteContents();
  const chip = createMentionChipElement(root.ownerDocument, label, {
    id: spanId,
    start,
    end: start + label.length,
    target,
  });
  const tail = trailingSpace ? root.ownerDocument.createTextNode(" ") : null;
  const fragment = root.ownerDocument.createDocumentFragment();
  fragment.append(chip);
  if (tail) fragment.append(tail);
  range.insertNode(fragment);
  const caret = start + label.length + (tail ? 1 : 0);
  setEditorSelection(root, caret, caret);
  return caret;
}

/** 移除 chip（连同紧跟的一个空格，若存在），返回移除前的纯文本偏移。 */
export function removeChipFromDom(chip: HTMLElement, removeTrailingSpace = true): number {
  const root = chip.closest(".input-editor") as HTMLElement | null;
  const parent = chip.parentNode;
  const before = root
    ? offsetOfPoint(root, parent ?? root, parent ? Array.from(parent.childNodes).indexOf(chip) : 0)
    : 0;
  const next = chip.nextSibling;
  if (removeTrailingSpace && next?.nodeType === Node.TEXT_NODE) {
    const value = next.textContent ?? "";
    if (value.startsWith(" ")) next.textContent = value.slice(1);
  }
  chip.remove();
  return before;
}

/** 找输入框内与目标匹配的所有 chip。 */
export function findChipsByTarget(root: HTMLElement, target: MentionSpanTarget): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const chip of Array.from(root.querySelectorAll<HTMLElement>(".mention-chip"))) {
    const current = chipTarget(chip);
    if (current && mentionTargetsEqual(current, target)) out.push(chip);
  }
  return out;
}

export function findChipById(root: HTMLElement, id: string): HTMLElement | null {
  for (const chip of Array.from(root.querySelectorAll<HTMLElement>(".mention-chip"))) {
    if (chip.dataset.mentionId === id) return chip;
  }
  return null;
}

/** 提取当前选区片段（用于应用内复制 / 剪切 chip 与文本）。 */
export function serializeSelectedFragment(root: HTMLElement): { text: string; spans: MentionSpan[] } | null {
  const selection = root.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return null;
  if (!root.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== root) return null;
  const holder = root.ownerDocument.createElement("div");
  holder.append(range.cloneContents());
  return serializeEditorDom(holder);
}

/**
 * 撤销 / 重做恢复附件时的快照合并：优先用同 id 的最新实时状态；
 * 解析中但既不在实时列表、也不在活动解析集合里的死占位直接丢弃（避免恢复成永久「解析中」）。
 */
export function mergeSnapshotFiles(
  snapshotFiles: readonly AgentFileAttachment[],
  liveFiles: readonly AgentFileAttachment[],
  activeParsingIds: ReadonlySet<string> = new Set(),
): AgentFileAttachment[] {
  const merged: AgentFileAttachment[] = [];
  for (const file of snapshotFiles) {
    const live = liveFiles.find((item) => item.id === file.id);
    if (file.status === "parsing" && !live && !activeParsingIds.has(file.id)) continue;
    if (
      live &&
      live.name === file.name &&
      live.injected === file.injected &&
      live.queuedFor === file.queuedFor &&
      (file.status === "parsing" || live.status === "ready")
    ) {
      merged.push({ ...live });
    } else {
      merged.push({ ...file });
    }
  }
  return merged;
}
