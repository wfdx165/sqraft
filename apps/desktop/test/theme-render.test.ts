import { describe, expect, it } from "vitest";
import {
  createEmptyDoc,
  createNode,
  DocStore,
  themeStats,
  type NodeId,
  type ResolvedPaint,
} from "@sqraft/core";
import { drawDocument, type RenderBackend } from "@sqraft/render";

/** 记录每个矩形拿到的填充色；其它绘制方法一律空实现。 */
function painting(): { backend: RenderBackend; fills: Map<NodeId, string> } {
  const fills = new Map<NodeId, string>();
  const noop = () => {};
  const backend = new Proxy({} as RenderBackend, {
    get: (_target, key) => {
      if (key === "drawRect") {
        return (node: { id: NodeId }, fill: ResolvedPaint | undefined) => {
          if (fill?.type === "solid") fills.set(node.id, fill.color);
        };
      }
      if (key === "drawText") {
        return (node: { id: NodeId }, fill: string) => fills.set(node.id, fill);
      }
      return noop;
    },
  });
  return { backend, fills };
}

/** 页面 › 深色画板 › 浅色画板（嵌套），每个画板里放一个引用同一 Token 的矩形。 */
function themedDoc() {
  const store = new DocStore(createEmptyDoc());
  store.doc.tokens["color/bg"] = { type: "color", values: { light: "#ffffff", dark: "#000000" } };
  const page = createNode("page", { name: "P", width: 800, height: 600 });
  const dark = createNode("frame", { name: "dark", width: 400, height: 300, themeMode: "dark" });
  const inner = createNode("frame", { name: "inner", width: 200, height: 100, themeMode: "light" });
  const a = createNode("rect", { name: "a", width: 10, height: 10, style: { fill: { token: "color/bg" } } });
  const b = createNode("rect", { name: "b", width: 10, height: 10, style: { fill: { token: "color/bg" } } });
  store.apply({ type: "node.create", params: { nodes: [page], parentId: null } });
  store.apply({ type: "node.create", params: { nodes: [dark], parentId: page.id } });
  store.apply({ type: "node.create", params: { nodes: [a], parentId: dark.id } });
  store.apply({ type: "node.create", params: { nodes: [inner], parentId: dark.id } });
  store.apply({ type: "node.create", params: { nodes: [b], parentId: inner.id } });
  return { store, page, dark, inner, a, b };
}

describe("主题：渲染上下文随遍历下传", () => {
  it("深色画板取 dark 列，嵌套的浅色画板再翻回来", () => {
    const { store, a, b } = themedDoc();
    const { backend, fills } = painting();
    drawDocument(backend, store.doc);
    expect(fills.get(a.id)).toBe("#000000");
    expect(fills.get(b.id)).toBe("#ffffff");
  });

  it("DrawOptions.theme 覆盖文档默认主题", () => {
    const { store, a, b } = themedDoc();
    store.doc.defaultTheme = "dark";
    const { backend, fills } = painting();
    drawDocument(backend, store.doc);
    expect(fills.get(a.id)).toBe("#000000");
    // 内层画板自己有 light 覆盖，不受根主题影响
    expect(fills.get(b.id)).toBe("#ffffff");
  });

  it("整份绘制不做任何祖先查询（themeStats.queries 为 0）", () => {
    const { store } = themedDoc();
    const { backend } = painting();
    themeStats.queries = 0;
    drawDocument(backend, store.doc);
    expect(themeStats.queries).toBe(0);
  });

  it("导出单棵子树时按该节点自身生效主题（一次性查询）", () => {
    const { store, a } = themedDoc();
    const { backend, fills } = painting();
    themeStats.queries = 0;
    drawDocument(backend, store.doc, { onlyRootIds: [a.id] });
    expect(fills.get(a.id)).toBe("#000000");
    expect(themeStats.queries).toBeGreaterThan(0);
  });

  it("导出子树时显式 theme 也生效（画板自身的覆盖仍优先）", () => {
    // 文档默认浅色、节点没有 themeMode：只有 options.theme 能让它变深
    const store = new DocStore(createEmptyDoc());
    store.doc.tokens["color/bg"] = { type: "color", values: { light: "#ffffff", dark: "#000000" } };
    const page = createNode("page", { name: "P", width: 800, height: 600 });
    const plain = createNode("rect", { name: "plain", width: 10, height: 10, style: { fill: { token: "color/bg" } } });
    const pinned = createNode("frame", { name: "pinned", width: 100, height: 100, themeMode: "light" });
    const inside = createNode("rect", { name: "inside", width: 10, height: 10, style: { fill: { token: "color/bg" } } });
    store.apply({ type: "node.create", params: { nodes: [page], parentId: null } });
    store.apply({ type: "node.create", params: { nodes: [plain], parentId: page.id } });
    store.apply({ type: "node.create", params: { nodes: [pinned], parentId: page.id } });
    store.apply({ type: "node.create", params: { nodes: [inside], parentId: pinned.id } });

    const { backend, fills } = painting();
    drawDocument(backend, store.doc, { onlyRootIds: [plain.id], theme: "dark" });
    expect(fills.get(plain.id)).toBe("#000000");

    const second = painting();
    drawDocument(second.backend, store.doc, { onlyRootIds: [pinned.id], theme: "dark" });
    expect(second.fills.get(inside.id)).toBe("#ffffff");
  });

  it("别名在渲染层同样展开", () => {
    const { store, a } = themedDoc();
    store.doc.tokens["color/alias"] = { type: "color", values: { light: { alias: "color/bg" } } };
    store.doc.nodes[a.id].style.fill = { token: "color/alias" };
    const { backend, fills } = painting();
    drawDocument(backend, store.doc);
    expect(fills.get(a.id)).toBe("#000000");
  });
});
