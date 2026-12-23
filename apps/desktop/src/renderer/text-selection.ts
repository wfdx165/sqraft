/** 判断当前 DOM 文本选区是否位于 Agent 对话消息区（用于 ⌘C / ⌘X 让位给原生文本行为）。 */
export function hasAgentMessageTextSelection(): boolean {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return false;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  if (!selection.toString().trim()) return false;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return Boolean(element?.closest(".agent-panel .messages"));
}
