import { afterEach, describe, expect, it } from "vitest";
import { DocStore, createDocWithPage, createNode, firstPageId, vectorBounds } from "@sqraft/core";
import { createDocTab, resetSessions } from "../sessions";
import { activateTab, docStore, hooks, ui } from "../store";
import { loadIconCatalog } from "./catalog";
import { ICON_DEFAULT_COLOR, ICON_STROKE } from "./constants";
import { applyIconAt, createIconNodes, insertIconFromPanel, replaceIconIn } from "./insert";

const catalog = await loadIconCatalog();
const search = catalog.icons.find((icon) => icon.name === "search")!;

describe("图标插入", () => {
  it("frame 固定 24 网格，子节点是一条描边路径", () => {
    const [frame, path] = createIconNodes(search, 24);
    expect(frame.name).toBe("icon/search");
    expect(frame.width).toBe(24);
    expect(frame.height).toBe(24);
    expect(frame.children).toEqual([path.id]);
    expect(path.parentId).toBe(frame.id);
    expect(path.style.stroke).toEqual({ value: ICON_DEFAULT_COLOR });
    expect(path.style.fill).toBeNull();
    expect(path.style.strokeWidth).toBe(ICON_STROKE);
    // 图形本身不必填满 24（search 约 18×18），但必须落在 viewBox 里
    const bounds = vectorBounds(path.vector!);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(24);
  });

  it("尺寸档按 viewBox 等比缩放", () => {
    const [, path] = createIconNodes(search, 48);
    const bounds = vectorBounds(path.vector!);
    // search 的几何在 24 网格里是 3..21；放大到 48 后是 6..42
    expect(bounds.x).toBeCloseTo(6, 0);
    expect(bounds.x + bounds.width).toBeCloseTo(42, 0);
  });

  it("一次 node.create 插入整颗图标，一次撤销全部撤回", () => {
    const store = new DocStore(createDocWithPage());
    const pageId = firstPageId(store.doc)!;
    const frameId = applyIconAt(store, search, 24, pageId, 10, 20);
    const frame = store.doc.nodes[frameId]!;
    expect(frame.parentId).toBe(pageId);
    expect(frame.x).toBe(10);
    expect(frame.y).toBe(20);
    const pathId = frame.children[0]!;
    expect(store.doc.nodes[pathId]?.type).toBe("path");

    expect(store.undo()).toBe(true);
    expect(store.doc.nodes[frameId]).toBeUndefined();
    expect(store.doc.nodes[pathId]).toBeUndefined();
    expect(store.doc.nodes[pageId]?.children).not.toContain(frameId);
  });

  it("替换只改几何与名字：位置、尺寸、颜色不变，一次撤销还原", async () => {
    const store = new DocStore(createDocWithPage());
    const pageId = firstPageId(store.doc)!;
    const frameId = applyIconAt(store, search, 32, pageId, 100, 120);
    const pathId = store.doc.nodes[frameId]!.children[0]!;
    const stroke = store.doc.nodes[pathId]!.style.stroke;

    const arrow = catalog.icons.find((icon) => icon.name === "arrow-left")!;
    expect(await replaceIconIn(store, frameId, arrow)).toBe(true);

    const frame = store.doc.nodes[frameId]!;
    const path = store.doc.nodes[pathId]!;
    expect(frame.name).toBe("icon/arrow-left");
    expect(frame.x).toBe(100);
    expect(frame.y).toBe(120);
    expect(frame.width).toBe(32);
    expect(frame.height).toBe(32);
    expect(path.name).toBe("arrow-left");
    expect(path.style.stroke).toEqual(stroke);
    // 32 网格里的几何，不应超过 frame
    expect(path.width).toBeLessThanOrEqual(32);
    expect(path.height).toBeLessThanOrEqual(32);

    expect(store.undo()).toBe(true);
    expect(store.doc.nodes[frameId]?.name).toBe("icon/search");
    expect(store.doc.nodes[pathId]?.name).toBe("search");
  });
});

describe("面板插入的页面与模式", () => {
  afterEach(() => {
    resetSessions();
    ui.mode = "edit";
    ui.selection = [];
    ui.activePageId = null;
    ui.expandedPageId = null;
    hooks.getActivePageId = () => null;
    hooks.focusPage = () => {};
  });

  it("pan 模式插入到视口页，并把活动页切过去", () => {
    const doc = createDocWithPage("A");
    const pageA = firstPageId(doc)!;
    const pageB = createNode("page", { name: "B", x: 2000, y: 0, width: 800, height: 600 });
    doc.rootIds.push(pageB.id);
    doc.nodes[pageB.id] = pageB;

    const tab = createDocTab(doc);
    activateTab(tab.id);
    ui.activePageId = pageA;
    ui.mode = "pan";
    hooks.getActivePageId = () => pageB.id;

    const focused: string[] = [];
    hooks.focusPage = (id) => {
      focused.push(id);
      ui.activePageId = id;
    };

    const frameId = insertIconFromPanel(search, 24)!;
    expect(focused).toEqual([pageB.id]);
    expect(ui.activePageId).toBe(pageB.id);
    expect(ui.mode).toBe("edit");
    expect(docStore.doc.nodes[frameId]?.parentId).toBe(pageB.id);
  });
});
