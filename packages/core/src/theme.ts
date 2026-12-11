/**
 * 主题解析（ADR-0042）。
 *
 * 只给"一次性查询"用：检查器 swatch、诊断、`screenshot(format:"text")`、`inspect_layout`
 * 这类需要知道"这个节点按哪个模式渲染"的地方。**渲染热路径不要调它**——`drawDocument`
 * 会把模式随深度优先遍历下传，逐节点向上找祖先会让一帧的代价随深度线性放大。
 */
import type { DocState, NodeId, ThemeMode } from "./model";

/**
 * `themeOf` 的调用计数：只给测试用。
 *
 * 渲染热路径必须保持 0（模式随遍历下传），一次导出 / 截图里只允许少数几次一次性查询；
 * 这条不变式没有别的办法断言，所以留一个计数在这里。
 */
export const themeStats = { queries: 0 };

/**
 * 节点生效的主题：就近祖先的 `themeMode` → `fallback`（缺省用文档 `defaultTheme`）→ `light`。
 *
 * `fallback` 是"根主题"：MCP 的 `theme` 参数与导出传进来的预览主题都走这里，
 * 画板自己的 `themeMode` 仍然优先——与渲染遍历的口径保持一致。
 */
export function themeOf(state: DocState, nodeId?: NodeId | null, fallback?: ThemeMode): ThemeMode {
  themeStats.queries += 1;
  const seen = new Set<NodeId>();
  let current = nodeId ?? null;
  while (current && !seen.has(current)) {
    seen.add(current);
    const node = state.nodes[current];
    if (!node) break;
    if (node.themeMode) return node.themeMode;
    current = node.parentId;
  }
  return fallback ?? state.defaultTheme ?? "light";
}
