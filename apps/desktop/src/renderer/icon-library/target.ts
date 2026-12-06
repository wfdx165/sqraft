/**
 * 图标落点判定：纯函数，便于测试，也避免把文档查询和 UI 副作用混在一起。
 *
 * - `iconContainerOf`：选中/指针下的节点里最近的、可放子节点的容器；
 * - `iconPageOf`：节点所属页面；
 * - `instanceAncestorOf`：节点链上最近的实例（插入要拒绝实例内部）；
 * - `placeIcon`：图标在父容器里的坐标（布局、落点、居中三种规则）。
 */
import type { DocNode, DocState, NodeId } from "@sqraft/core";
import { ICON_NAME_PREFIX } from "./constants";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * 最近的、可放子节点的容器。
 * 图标自己的 frame 不算容器（拖到图标上应落到它所在的容器），锁定节点也跳过。
 */
export function iconContainerOf(doc: DocState, nodeId: NodeId | null): DocNode | null {
  let node = nodeId ? doc.nodes[nodeId] : undefined;
  while (node) {
    const isContainer = node.type === "frame" || node.type === "component";
    const isIconFrame = node.type === "frame" && node.name.startsWith(ICON_NAME_PREFIX);
    if (isContainer && !node.locked && !isIconFrame) return node;
    node = node.parentId ? doc.nodes[node.parentId] : undefined;
  }
  return null;
}

/** 节点所属页面。 */
export function iconPageOf(doc: DocState, node: DocNode): DocNode | null {
  let cur: DocNode | undefined = node;
  while (cur) {
    if (cur.type === "page") return cur;
    cur = cur.parentId ? doc.nodes[cur.parentId] : undefined;
  }
  return null;
}

/** 节点链上最近的组件实例；没有返回 null。 */
export function instanceAncestorOf(doc: DocState, nodeId: NodeId): NodeId | null {
  let cur: DocNode | undefined = doc.nodes[nodeId];
  while (cur) {
    if (cur.type === "instance") return cur.id;
    cur = cur.parentId ? doc.nodes[cur.parentId] : undefined;
  }
  return null;
}

/**
 * 图标在父容器里的落点：
 * 自动布局接管位置（0,0，追加到末尾）；有落点则夹在容器内；否则居中。
 */
export function placeIcon(
  parent: DocNode,
  size: number,
  anchorLocal: { x: number; y: number } | null,
): { x: number; y: number } {
  if (parent.layout) return { x: 0, y: 0 };
  if (anchorLocal) {
    return {
      x: clamp(anchorLocal.x - size / 2, 0, Math.max(0, parent.width - size)),
      y: clamp(anchorLocal.y - size / 2, 0, Math.max(0, parent.height - size)),
    };
  }
  return {
    x: Math.round((parent.width - size) / 2),
    y: Math.round((parent.height - size) / 2),
  };
}
