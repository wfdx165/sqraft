/**
 * 主进程应用菜单模型 → 渲染层自绘菜单项。
 *
 * 模型里的分隔线是独立项（`label: "", separator: true`），而 `ContextMenu` 的语义是
 * 「在这一项之前画分隔线」；这里把独立分隔线折叠到下一项上，并去掉首尾悬空项。
 */
import type { AppMenuAction, AppMenuItem } from "../shared/ipc";
import type { ContextMenuItem } from "./context-menu";

export function toContextMenuItems(
  items: AppMenuItem[],
  invoke: (action: AppMenuAction) => void,
): ContextMenuItem[] {
  const out: ContextMenuItem[] = [];
  let separator = false;
  for (const item of items) {
    if (item.separator) {
      if (out.length > 0) separator = true;
      continue;
    }
    const next: ContextMenuItem = {
      label: item.label,
      hint: item.hint,
      disabled: item.disabled,
      run: item.action ? () => invoke(item.action!) : undefined,
    };
    if (item.children?.length) next.children = toContextMenuItems(item.children, invoke);
    if (separator) {
      next.separator = true;
      separator = false;
    }
    out.push(next);
  }
  return out;
}
