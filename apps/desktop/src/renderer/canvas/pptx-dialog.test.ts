import { describe, expect, it } from "vitest";
import { createEmptyDoc, createNode } from "@sqraft/core";
import {
  normalizePptxRatio,
  pptxDialogPages,
  reconcilePptxDialog,
  reorderPptxPages,
  selectedPptxPageIds,
} from "./pptx-dialog";

function docWithPages() {
  const doc = createEmptyDoc();
  const a = createNode("page", { name: "A", width: 1440, height: 810 });
  const b = createNode("page", { name: "B", width: 1000, height: 1000 });
  const c = createNode("page", { name: "C", width: 1440, height: 810 });
  const component = createNode("component", { name: "母版" });
  for (const node of [a, b, c, component]) doc.nodes[node.id] = node;
  doc.rootIds.push(a.id, component.id, b.id, c.id);
  return { doc, ids: [a.id, b.id, c.id] as const };
}

describe("PPTX 导出对话框纯逻辑", () => {
  it("页面列表按文档顺序，跳过非 page 根节点", () => {
    const { doc, ids } = docWithPages();
    expect(pptxDialogPages(doc).map((page) => page.id)).toEqual([...ids]);
    expect(pptxDialogPages(doc)[0]).toMatchObject({ name: "A", width: 1440, height: 810 });
  });

  it("默认全选按文档页序导出；取消勾选后跳过该页", () => {
    const { doc, ids } = docWithPages();
    const order = pptxDialogPages(doc).map((page) => page.id);
    const selected = new Set(order);
    expect(selectedPptxPageIds(order, selected)).toEqual([...ids]);
    selected.delete(ids[1]!);
    expect(selectedPptxPageIds(order, selected)).toEqual([ids[0], ids[2]]);
  });

  it("拖拽排序只改临时页序，不修改原数组与文档", () => {
    const { doc, ids } = docWithPages();
    const order = [...ids];
    const [a, b, c] = ids;

    // 向下：放到目标位置（目标之后）
    expect(reorderPptxPages(order, a, b)).toEqual([b, a, c]);
    expect(reorderPptxPages(order, a, c)).toEqual([b, c, a]);
    // 向上：放到目标位置（目标之前）
    expect(reorderPptxPages(order, c, b)).toEqual([a, c, b]);
    expect(reorderPptxPages(order, c, a)).toEqual([c, a, b]);
    // 同项 / 未知 id 不变，且不改原数组
    expect(reorderPptxPages(order, a, a)).toEqual([...ids]);
    expect(reorderPptxPages(order, "missing", a)).toEqual([...ids]);
    expect(order).toEqual([...ids]);
    expect(doc.rootIds.filter((id) => doc.nodes[id]?.type === "page")).toEqual([...ids]);
  });

  it("文档页面变化后对齐页序与勾选：删页移除、新页追加并按全选态决定勾选", () => {
    const { ids } = docWithPages();
    const [a, b, c] = ids;
    // 全选态：删掉 b、新增 d -> d 自动勾选
    const all = reconcilePptxDialog([a, b, c], new Set([a, b, c]), [a, c, "d"]);
    expect(all.order).toEqual([a, c, "d"]);
    expect([...all.selected].sort()).toEqual([a, c, "d"].sort());

    // 非全选态：保留勾选与相对顺序，新页不自动勾选
    const partial = reconcilePptxDialog([a, b, c], new Set([c]), [b, c, "d"]);
    expect(partial.order).toEqual([b, c, "d"]);
    expect([...partial.selected]).toEqual([c]);

    // 0 页打开后新增页视为全选态
    const fromEmpty = reconcilePptxDialog([], new Set(), ["d"]);
    expect(fromEmpty.order).toEqual(["d"]);
    expect([...fromEmpty.selected]).toEqual(["d"]);
  });

  it("跟随页面在混合尺寸时退回 16:9，尺寸一致时保留", () => {
    const same = [{ width: 1440, height: 810 }];
    const mixed = [
      { width: 1440, height: 810 },
      { width: 1000, height: 1000 },
    ];
    expect(normalizePptxRatio("follow", same)).toBe("follow");
    expect(normalizePptxRatio("follow", mixed)).toBe("16:9");
    expect(normalizePptxRatio("follow", [])).toBe("16:9");
    expect(normalizePptxRatio("4:3", mixed)).toBe("4:3");
  });
});
