/**
 * PPTX 导出对话框的纯逻辑（可在 Node 下单测）：
 * 页面列表快照、临时页序拖拽、勾选顺序、跟随页面选项的自动退回。
 * 不写文档：勾选与顺序都只活在对话框生命周期里。
 */
import type { DocState, NodeId } from "@sqraft/core";
import { canFollowPages, type PageSize, type PptxRatio } from "./pptx-export";

export interface PptxDialogPage extends PageSize {
  id: NodeId;
  name: string;
}

/** 按文档页面顺序取所有 page（跳过组件等其它根节点）。 */
export function pptxDialogPages(doc: DocState): PptxDialogPage[] {
  const out: PptxDialogPage[] = [];
  for (const id of doc.rootIds) {
    const node = doc.nodes[id];
    if (!node || node.type !== "page") continue;
    out.push({ id: node.id, name: node.name, width: node.width, height: node.height });
  }
  return out;
}

/**
 * 拖拽调整本次导出页序：把 fromId 放到 toId 所在的位置（向上拖插到目标前，向下拖插到目标后）。
 * 不修改入参。
 */
export function reorderPptxPages(order: readonly NodeId[], fromId: NodeId, toId: NodeId): NodeId[] {
  const next = [...order];
  if (fromId === toId) return next;
  const from = next.indexOf(fromId);
  const to = next.indexOf(toId);
  if (from < 0 || to < 0) return next;
  next.splice(from, 1);
  // from < to 时移除后目标左移一位，插到 to 正好落在目标之后；
  // from > to 时目标未移动，插到 to 正好落在目标之前。
  next.splice(to, 0, fromId);
  return next;
}

/** 对齐文档页面变化后的临时页序与勾选（删页移除、新页追加；变化前全选则新页也默认选中）。 */
export function reconcilePptxDialog(
  order: readonly NodeId[],
  selected: ReadonlySet<NodeId>,
  liveIds: readonly NodeId[],
): { order: NodeId[]; selected: Set<NodeId> } {
  const live = new Set(liveIds);
  const known = new Set(order);
  const allSelectedBefore = selected.size === order.length;
  const nextOrder = order.filter((id) => live.has(id));
  for (const id of liveIds) {
    if (!known.has(id)) nextOrder.push(id);
  }
  const nextSelected = new Set([...selected].filter((id) => live.has(id)));
  if (allSelectedBefore) {
    for (const id of liveIds) {
      if (!known.has(id)) nextSelected.add(id);
    }
  }
  return { order: nextOrder, selected: nextSelected };
}

/** 按当前顺序取勾选的页面 id（导出顺序）。 */
export function selectedPptxPageIds(order: readonly NodeId[], selected: ReadonlySet<NodeId>): NodeId[] {
  return order.filter((id) => selected.has(id));
}

/** 跟随页面要求所选页面尺寸一致；不满足时自动退回 16:9。 */
export function normalizePptxRatio(ratio: PptxRatio, selectedPages: readonly PageSize[]): PptxRatio {
  return ratio === "follow" && !canFollowPages(selectedPages) ? "16:9" : ratio;
}
