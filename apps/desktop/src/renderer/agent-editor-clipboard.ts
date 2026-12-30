/**
 * Agent 输入框的应用内剪贴板快照与粘贴桥。
 * - 只有「同会话 + 系统剪贴板纯文本未变化」时才恢复 chip 与附件快照；
 * - 完整附件内容只存在渲染层内存，不写入系统剪贴板（跨应用自然降级为纯文本）；
 * - 粘贴桥用 WeakMap 按 contenteditable 元素绑定，避免多标签串用。
 */
import type { ChipClipboardPayload } from "./agent-editor";

export interface AgentEditorPasteHandler {
  sessionId(): string;
  pastePayload(payload: ChipClipboardPayload): void;
  pasteText(text: string): void;
}

interface AgentClipboardSnapshot {
  sessionId: string;
  plainText: string;
  payload: ChipClipboardPayload;
}

let snapshot: AgentClipboardSnapshot | null = null;
const pasteHandlers = new WeakMap<Element, AgentEditorPasteHandler>();

function normalizeClipboardText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function rememberAgentClipboardSnapshot(
  sessionId: string,
  payload: ChipClipboardPayload,
  plainText: string,
): void {
  snapshot = { sessionId, plainText: normalizeClipboardText(plainText), payload };
}

export function matchAgentClipboardSnapshot(
  sessionId: string,
  clipboardText: string,
): ChipClipboardPayload | null {
  if (!snapshot) return null;
  if (snapshot.sessionId !== sessionId) return null;
  if (snapshot.plainText !== normalizeClipboardText(clipboardText)) return null;
  return snapshot.payload;
}

export function clearAgentClipboardSnapshot(): void {
  snapshot = null;
}

export function clearAgentClipboardSnapshotForSession(sessionId: string): void {
  if (snapshot?.sessionId === sessionId) snapshot = null;
}

export function registerAgentEditorPasteHandler(
  editor: Element,
  handler: AgentEditorPasteHandler,
): () => void {
  pasteHandlers.set(editor, handler);
  return () => {
    if (pasteHandlers.get(editor) === handler) pasteHandlers.delete(editor);
  };
}

export function getAgentEditorPasteHandler(editor: Element | null | undefined): AgentEditorPasteHandler | null {
  if (!editor) return null;
  return pasteHandlers.get(editor) ?? null;
}
