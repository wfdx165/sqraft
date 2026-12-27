import { describe, expect, it, vi } from "vitest";
import { createEmptyDoc, createNode, type DocNode, type DocState, type NodeType } from "@sqraft/core";
import { SLIDE_16_9 } from "./pptx-export";
import { runEditablePptxExport, type PptxEditableFlowDeps } from "./pptx-editable-flow";
import type { PptxEditableSlideInput, PptxMediaFile } from "./pptx-native-xml";

const PNG: PptxMediaFile = { bytes: new Uint8Array([1, 2, 3]), ext: "png" };
const measure = (text: string): number => [...text].length * 10;

function docWithPage(width = 1440, height = 810) {
  const doc = createEmptyDoc();
  const page = createNode("page", { name: "P1", width, height });
  doc.nodes[page.id] = page;
  doc.rootIds.push(page.id);
  return { doc, page };
}

function add(doc: DocState, parent: DocNode, type: NodeType, patch: Partial<DocNode> = {}): DocNode {
  const node = createNode(type, { name: patch.name ?? type, ...patch, parentId: parent.id });
  doc.nodes[node.id] = node;
  parent.children.push(node.id);
  return node;
}

function baseDeps(doc: DocState, pageId: string): PptxEditableFlowDeps {
  return {
    doc,
    pageIds: [pageId],
    ratio: "16:9",
    measure,
    suggestedName: "deck.pptx",
    waitFonts: async () => {},
    ensureAsset: async () => null,
    ensureLinked: async () => null,
    readAssetMedia: async () => PNG,
    resolveLinkedMedia: async () => PNG,
    renderPlaceholder: async () => PNG,
    renderFallback: async () => PNG,
    renderBackground: async () => PNG,
    build: () => new Uint8Array([9, 8, 7]),
    save: async () => ({ status: "ok", name: "deck.pptx" }),
  };
}

function slideCapture(deps: PptxEditableFlowDeps) {
  const calls: PptxEditableSlideInput[] = [];
  const build = vi.fn((slides: readonly PptxEditableSlideInput[]) => {
    calls.push(...slides);
    return new Uint8Array([9, 8, 7]);
  });
  return { calls, build: Object.assign(deps, { build }) };
}

describe("可编辑导出流程", () => {
  it("整合：规划 → 媒体解析 → 打包 → 保存，进度与计数正确", async () => {
    const { doc, page } = docWithPage();
    const rect = add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#ff0000" } } });
    const image = add(doc, page, "image", {
      x: 100,
      y: 0,
      width: 50,
      height: 50,
      image: { assetId: "a1", naturalWidth: 100, naturalHeight: 100 },
    });
    const blurred = add(doc, page, "rect", {
      x: 200,
      y: 0,
      width: 50,
      height: 50,
      style: { fill: { value: "#ffffff" }, effects: [{ type: "layer-blur", visible: true, radius: 4 }] },
    });
    const deps = baseDeps(doc, page.id);
    const { calls } = slideCapture(deps);
    const progress: number[] = [];
    deps.onProgress = (current) => progress.push(current);
    const readAssetMedia = vi.fn(async () => PNG);
    deps.readAssetMedia = readAssetMedia;
    const renderFallback = vi.fn(async () => PNG);
    deps.renderFallback = renderFallback;
    const save = vi.fn(async () => ({ status: "ok" as const, name: "deck.pptx" }));
    deps.save = save;

    const result = await runEditablePptxExport(deps);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result).toMatchObject({
      name: "deck.pptx",
      bytes: 3,
      pages: 1,
      nativeCount: 2,
      rasterCount: 1,
      linkedFailed: 0,
    });
    expect(result.fallbackEntries.map((entry) => [entry.nodeId, entry.reason])).toEqual([[blurred.id, "blur"]]);
    expect(progress).toEqual([1]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.media?.byNode[image.id]).toEqual(PNG);
    expect(calls[0]!.media?.byNode[blurred.id]).toEqual(PNG);
    expect(readAssetMedia).toHaveBeenCalledWith("a1");
    expect(renderFallback).toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: "deck.pptx", format: "pptx" }));
    void rect;
  });

  it("链接图失败不阻断：占位媒体替换并计数 linkedFailed", async () => {
    const { doc, page } = docWithPage();
    const image = add(doc, page, "image", {
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      image: { sourceUrl: "https://example.com/x.png", naturalWidth: 100, naturalHeight: 100 },
    });
    const deps = baseDeps(doc, page.id);
    deps.ensureLinked = async () => null;
    deps.resolveLinkedMedia = async () => null;
    const placeholder = vi.fn(async () => ({ bytes: new Uint8Array([5, 5]), ext: "png" as const }));
    deps.renderPlaceholder = placeholder;
    const { calls } = slideCapture(deps);
    const result = await runEditablePptxExport(deps);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.linkedFailed).toBe(1);
    expect(placeholder).toHaveBeenCalled();
    expect(calls[0]!.media?.byNode[image.id]?.bytes).toEqual(new Uint8Array([5, 5]));
  });

  it("链接图成功时直接用解析出的媒体，不调用占位渲染", async () => {
    const { doc, page } = docWithPage();
    const image = add(doc, page, "image", {
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      image: { sourceUrl: "https://example.com/ok.png", naturalWidth: 100, naturalHeight: 100 },
    });
    const deps = baseDeps(doc, page.id);
    deps.ensureLinked = async () => ({ width: 100, height: 100 });
    const placeholder = vi.fn(async () => PNG);
    deps.renderPlaceholder = placeholder;
    const { calls } = slideCapture(deps);
    const result = await runEditablePptxExport(deps);
    expect(result.status).toBe("ok");
    expect(placeholder).not.toHaveBeenCalled();
    expect(calls[0]!.media?.byNode[image.id]).toEqual(PNG);
  });

  it("像素护栏：页面 2x 超限整份中止，不渲染不保存", async () => {
    const { doc, page } = docWithPage(10000, 10000);
    const deps = baseDeps(doc, page.id);
    const save = vi.fn();
    deps.save = save;
    const renderFallback = vi.fn(async () => PNG);
    deps.renderFallback = renderFallback;
    const result = await runEditablePptxExport(deps);
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.failure).toEqual({ code: "too-large", page: 1 });
    expect(save).not.toHaveBeenCalled();
    expect(renderFallback).not.toHaveBeenCalled();
  });

  it("降级渲染失败 / 背景渲染失败 → render-failed 且不落盘", async () => {
    {
      const { doc, page } = docWithPage();
      add(doc, page, "rect", {
        x: 0,
        y: 0,
        width: 50,
        height: 50,
        style: { fill: { value: "#fff" }, effects: [{ type: "layer-blur", visible: true, radius: 4 }] },
      });
      const deps = baseDeps(doc, page.id);
      deps.renderFallback = async () => null;
      const save = vi.fn();
      deps.save = save;
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("error");
      if (result.status === "error") expect(result.failure).toEqual({ code: "render-failed", page: 1 });
      expect(save).not.toHaveBeenCalled();
    }
    {
      const { doc, page } = docWithPage();
      page.backgroundImage = { assetId: "bg", fit: "cover" };
      add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#fff" } } });
      const deps = baseDeps(doc, page.id);
      deps.renderBackground = async () => null;
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("error");
      if (result.status === "error") expect(result.failure).toEqual({ code: "render-failed", page: 1 });
    }
  });

  it("栅格背景图传入 slides.media.background", async () => {
    const { doc, page } = docWithPage();
    page.backgroundImage = { assetId: "bg", fit: "cover" };
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#fff" } } });
    const deps = baseDeps(doc, page.id);
    const { calls } = slideCapture(deps);
    const renderBackground = vi.fn(async () => PNG);
    deps.renderBackground = renderBackground;
    const result = await runEditablePptxExport(deps);
    expect(result.status).toBe("ok");
    expect(renderBackground).toHaveBeenCalledWith(page.id);
    expect(calls[0]!.media?.background).toEqual(PNG);
  });

  it("保存取消 / 保存失败 / 打包失败映射到既有错误码", async () => {
    const { doc, page } = docWithPage();
    add(doc, page, "rect", { x: 0, y: 0, width: 50, height: 50, style: { fill: { value: "#fff" } } });

    {
      const deps = baseDeps(doc, page.id);
      deps.save = async () => ({ status: "canceled" });
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("canceled");
      if (result.status === "canceled") expect(result.nativeCount).toBe(1);
    }
    {
      const deps = baseDeps(doc, page.id);
      deps.save = async () => ({ status: "error", message: "磁盘只读" });
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("error");
      if (result.status === "error") expect(result.failure).toEqual({ code: "save", message: "磁盘只读" });
    }
    {
      const deps = baseDeps(doc, page.id);
      deps.build = () => {
        throw new Error("坏包");
      };
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("error");
      if (result.status === "error") expect(result.failure).toEqual({ code: "build-failed", detail: "坏包" });
    }
  });

  it("字体嵌入：成功清单 / 失败并入回退 / 抛错降级；未开启时不调用 resolveFonts", async () => {
    const { doc, page } = docWithPage();
    add(doc, page, "text", { x: 0, y: 0, width: 100, height: 30, text: "Hi", style: { fontSize: 20 } });
    {
      const deps = baseDeps(doc, page.id);
      deps.embedFonts = true;
      let receivedFonts: unknown;
      deps.build = (_slides, _size, options) => {
        receivedFonts = options.fonts;
        return new Uint8Array([1]);
      };
      deps.resolveFonts = async () => ({
        fonts: [{ family: "Geist Variable", regular: new Uint8Array([1, 2]) }],
        embeddedFamilies: ["Geist Variable"],
        failedFamilies: ["PingFang SC"],
        embeddedBytes: 2,
      });
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.embeddedFamilies).toEqual(["Geist Variable"]);
      expect(result.fontFallbackFamilies).toEqual(["PingFang SC"]);
      expect(receivedFonts).toHaveLength(1);
    }
    {
      const deps = baseDeps(doc, page.id);
      deps.embedFonts = true;
      deps.resolveFonts = async () => {
        throw new Error("库挂了");
      };
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("ok");
      if (result.status === "ok") expect(result.fontFallbackFamilies).toEqual(["Geist Variable", "PingFang SC"]);
    }
    {
      const deps = baseDeps(doc, page.id);
      const resolveFonts = vi.fn();
      deps.resolveFonts = resolveFonts;
      const result = await runEditablePptxExport(deps);
      expect(result.status).toBe("ok");
      expect(resolveFonts).not.toHaveBeenCalled();
      if (result.status === "ok") expect(result.fontFallbackFamilies).toEqual(["Geist Variable"]);
    }
  });

  it("页面校验：no-pages / missing-page / follow-unavailable", async () => {
    const { doc, page } = docWithPage();
    const empty = await runEditablePptxExport({ ...baseDeps(doc, page.id), pageIds: [] });
    expect(empty.status === "error" && empty.failure).toEqual({ code: "no-pages" });

    const missing = await runEditablePptxExport({ ...baseDeps(doc, page.id), pageIds: ["missing"] });
    expect(missing.status === "error" && missing.failure).toEqual({ code: "missing-page" });

    const other = createNode("page", { name: "P2", width: 1000, height: 1000 });
    doc.nodes[other.id] = other;
    doc.rootIds.push(other.id);
    const follow = await runEditablePptxExport({
      ...baseDeps(doc, page.id),
      pageIds: [page.id, other.id],
      ratio: "follow",
    });
    expect(follow.status === "error" && follow.failure).toEqual({ code: "follow-unavailable" });
    expect(slideSizeOfForTest()).toEqual(SLIDE_16_9);
  });
});

function slideSizeOfForTest() {
  return SLIDE_16_9;
}
