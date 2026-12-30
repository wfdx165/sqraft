/**
 * 键盘 / 右键事件目标判断：画布全局监听需要忽略输入类目标。
 * contenteditable 编辑器（如 Agent 输入框）与 Agent 面板内控件都不应触发画布快捷键。
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest("[contenteditable='true'], .agent-panel"));
}
