import { describe, expect, it } from "vitest";
import { createEmptyDoc, createNode } from "@sqraft/core";
import {
  defaultPptxExportOptions,
  formatPptxSize,
  IDLE_FONT_PREPARATION,
  mergePptxPreflightFonts,
  normalizePptxRatio,
  pptxDialogPages,
  pptxPreflight,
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

describe("PPTX 导出对话框：导出方式与预检", () => {
  const measure = (text: string): number => [...text].length * 10;

  function docWithContent() {
    const { doc, ids } = docWithPages();
    const [a] = ids;
    const rect = createNode("rect", {
      name: "矩形",
      parentId: a,
      width: 100,
      height: 50,
      style: { fill: { value: "#ff0000" } },
    });
    const blur = createNode("rect", {
      name: "模糊卡片",
      parentId: a,
      width: 100,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [{ type: "layer-blur", visible: true, radius: 4 }] },
    });
    const text = createNode("text", {
      name: "标题",
      parentId: a,
      width: 200,
      height: 40,
      text: "Hello",
      style: { fontSize: 20 },
    });
    for (const node of [rect, blur, text]) {
      doc.nodes[node.id] = node;
      doc.nodes[a]!.children.push(node.id);
    }
    return { doc, ids };
  }

  it("默认选项：可编辑 + 不嵌入字体（每次打开恢复默认）", () => {
    expect(defaultPptxExportOptions()).toEqual({ mode: "editable", embedFonts: false });
    // 返回新对象，调用方修改不会污染后续默认值
    const first = defaultPptxExportOptions();
    first.mode = "image";
    expect(defaultPptxExportOptions().mode).toBe("editable");
  });

  it("预检与导出共用规划：统计原生 / 栅格 / 回退清单；未选页面返回 null", () => {
    const { doc, ids } = docWithContent();
    expect(pptxPreflight({ doc, pageIds: [], ratio: "16:9", measure })).toBeNull();
    const preflight = pptxPreflight({ doc, pageIds: [ids[0]!], ratio: "16:9", measure })!;
    expect(preflight.nativeCount).toBe(2);
    expect(preflight.rasterCount).toBe(1);
    expect(preflight.fallbackEntries).toEqual([
      expect.objectContaining({ pageId: ids[0], nodeName: "模糊卡片", reason: "blur", rasterized: true }),
    ]);
    expect(preflight.fontFallbackFamilies).toEqual(["Geist Variable"]);
    expect(preflight.toEmbed).toEqual([]);
    expect(preflight.plan.pages).toHaveLength(1);
    // 预检不修改文档
    expect(doc.nodes[ids[0]!]!.children).toHaveLength(3);
  });

  it("勾选页面变化后预检数字随页序 / 选择变化；开启嵌入给出候选与预估体积", () => {
    const { doc, ids } = docWithContent();
    const second = createNode("rect", {
      name: "B 页矩形",
      parentId: ids[1],
      width: 50,
      height: 50,
      style: { fill: { value: "#00ff00" } },
    });
    doc.nodes[second.id] = second;
    doc.nodes[ids[1]!]!.children.push(second.id);
    const onlyB = pptxPreflight({ doc, pageIds: [ids[1]!], ratio: "16:9", measure })!;
    expect(onlyB.nativeCount).toBe(1);
    expect(onlyB.rasterCount).toBe(0);
    expect(onlyB.fallbackEntries).toEqual([]);
    expect(onlyB.fontFallbackFamilies).toEqual([]);

    const embedded = pptxPreflight({ doc, pageIds: [ids[0]!], ratio: "16:9", embedFonts: true, measure })!;
    expect(embedded.fontFallbackFamilies).toEqual([]);
    expect(
      embedded.toEmbed.map((font) => ({ family: font.family, source: font.source })),
    ).toEqual([
      { family: "Geist Variable", source: "geist" },
      { family: "PingFang SC", source: "system" },
    ]);
    // 嵌入开启时最终字体回退以异步准备结果为准（见 merge 测试）
    const checking = mergePptxPreflightFonts(
      embedded,
      { ...IDLE_FONT_PREPARATION, status: "checking", key: "k" },
      true,
    );
    expect(checking).toEqual({
      checking: true,
      fontFallbackFamilies: [],
      fontsToEmbed: ["Geist Variable", "PingFang SC"],
      estimatedBytes: 0,
    });
    const ready = mergePptxPreflightFonts(
      embedded,
      {
        status: "ready",
        key: "k",
        failedFamilies: ["PingFang SC"],
        embeddedFamilies: ["Geist Variable"],
        embeddedBytes: 123456,
      },
      true,
    );
    expect(ready).toEqual({
      checking: false,
      fontFallbackFamilies: ["PingFang SC"],
      fontsToEmbed: ["Geist Variable"],
      estimatedBytes: 123456,
    });
    // 未开启嵌入时沿用规划器的回退清单
    expect(mergePptxPreflightFonts(embedded, { ...IDLE_FONT_PREPARATION }, false)).toEqual({
      checking: false,
      fontFallbackFamilies: [],
      fontsToEmbed: [],
      estimatedBytes: 0,
    });
    expect(mergePptxPreflightFonts(null, { ...IDLE_FONT_PREPARATION }, true)).toEqual({
      checking: false,
      fontFallbackFamilies: [],
      fontsToEmbed: [],
      estimatedBytes: 0,
    });

    // follow 在尺寸不一致时不可用：规划返回 null，不崩
    expect(pptxPreflight({ doc, pageIds: [ids[0]!, ids[1]!], ratio: "follow", measure })).toBeNull();
  });

  it("体积显示格式", () => {
    expect(formatPptxSize(0)).toBe("0 KB");
    expect(formatPptxSize(2048)).toBe("2 KB");
    expect(formatPptxSize(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(formatPptxSize(512)).toBe("512 B");
  });
});
