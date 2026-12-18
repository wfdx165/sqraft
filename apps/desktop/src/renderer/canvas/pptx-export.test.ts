import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { createEmptyDoc, createNode, type DocState } from "@sqraft/core";
import {
  EMU_PER_PX,
  PPTX_ZIP_MTIME,
  SLIDE_16_9,
  SLIDE_4_3,
  buildPptx,
  canFollowPages,
  containRect,
  runPptxExport,
  slideSizeOf,
  type PageSize,
  type PptxExportRunDeps,
  type PptxSlideInput,
} from "./pptx-export";

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);

/** 把关系目标解析成 zip 里的条目名（按源 part 所在目录展开 `..` / `.`）。 */
function relTargetPath(relsPath: string, target: string): string {
  const sourceDir = relsPath === "_rels/.rels" ? "" : relsPath.replace(/\/_rels\/[^/]+\.rels$/, "");
  const parts = sourceDir ? sourceDir.split("/").filter(Boolean) : [];
  for (const segment of target.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function relsOf(entries: Record<string, Uint8Array>, path: string): { id: string; target: string }[] {
  const xml = strFromU8(entries[path]!);
  return [...xml.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((match) => ({
    id: match[1]!,
    target: match[2]!,
  }));
}

function twoSlides(): PptxSlideInput[] {
  return [
    { png: PNG_A, page: { width: 1440, height: 810 } },
    { png: PNG_B, page: { width: 1000, height: 1000 } },
  ];
}

describe("PPTX 画布尺寸", () => {
  it("固定比例返回标准 EMU 尺寸，不依赖页面", () => {
    expect(slideSizeOf("16:9", [])).toEqual(SLIDE_16_9);
    expect(slideSizeOf("4:3", [])).toEqual(SLIDE_4_3);
    expect(SLIDE_16_9).toEqual({ cx: 12192000, cy: 6858000 });
    expect(SLIDE_4_3).toEqual({ cx: 9144000, cy: 6858000 });
  });

  it("跟随页面按 96 px/in（9525 EMU/px）换算", () => {
    const pages = [
      { width: 1440, height: 810 },
      { width: 1440, height: 810 },
    ];
    expect(canFollowPages(pages)).toBe(true);
    expect(slideSizeOf("follow", pages)).toEqual({
      cx: 1440 * EMU_PER_PX,
      cy: 810 * EMU_PER_PX,
    });
  });

  it("页面为空、尺寸不一致或非法时跟随页面不可用", () => {
    expect(canFollowPages([])).toBe(false);
    expect(slideSizeOf("follow", [])).toBeNull();
    const mixed: PageSize[] = [
      { width: 1440, height: 810 },
      { width: 1024, height: 768 },
    ];
    expect(canFollowPages(mixed)).toBe(false);
    expect(slideSizeOf("follow", mixed)).toBeNull();
    expect(slideSizeOf("follow", [{ width: 0, height: 810 }])).toBeNull();
    expect(slideSizeOf("follow", [{ width: Number.NaN, height: 810 }])).toBeNull();
  });
});

describe("PPTX contain 取景", () => {
  it("比例一致时铺满画布", () => {
    expect(containRect({ width: 1440, height: 810 }, SLIDE_16_9)).toEqual({
      x: 0,
      y: 0,
      width: 12192000,
      height: 6858000,
    });
    expect(containRect({ width: 1000, height: 750 }, SLIDE_4_3)).toEqual({
      x: 0,
      y: 0,
      width: 9144000,
      height: 6858000,
    });
  });

  it("方形页面在 16:9 里按高度铺满并水平居中，不裁不拉伸", () => {
    expect(containRect({ width: 1000, height: 1000 }, SLIDE_16_9)).toEqual({
      x: 2667000,
      y: 0,
      width: 6858000,
      height: 6858000,
    });
  });

  it("竖屏页面在 16:9 里按高度居中；横宽页面按宽度居中", () => {
    const tall = containRect({ width: 375, height: 812 }, SLIDE_16_9);
    expect(tall.height).toBe(SLIDE_16_9.cy);
    expect(tall.width).toBeLessThan(SLIDE_16_9.cx);
    expect(tall.x * 2 + tall.width).toBeGreaterThanOrEqual(SLIDE_16_9.cx - 1);
    expect(tall.y).toBe(0);

    const wide = containRect({ width: 2000, height: 500 }, SLIDE_16_9);
    expect(wide.width).toBe(SLIDE_16_9.cx);
    expect(wide.height).toBeLessThan(SLIDE_16_9.cy);
    expect(wide.y).toBeGreaterThan(0);
    expect(wide.y * 2 + wide.height).toBeGreaterThanOrEqual(SLIDE_16_9.cy - 1);
  });
});

describe("最小 PPTX 打包", () => {
  it("产出可解包的最小结构，关系目标闭合、图片原样保留", () => {
    const bytes = buildPptx(twoSlides(), SLIDE_16_9);
    const entries = unzipSync(bytes);
    const names = Object.keys(entries).sort();
    expect(names).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "docProps/app.xml",
        "docProps/core.xml",
        "ppt/_rels/presentation.xml.rels",
        "ppt/presProps.xml",
        "ppt/presentation.xml",
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        "ppt/slideLayouts/slideLayout1.xml",
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        "ppt/slideMasters/slideMaster1.xml",
        "ppt/slides/_rels/slide1.xml.rels",
        "ppt/slides/_rels/slide2.xml.rels",
        "ppt/slides/slide1.xml",
        "ppt/slides/slide2.xml",
        "ppt/tableStyles.xml",
        "ppt/theme/theme1.xml",
        "ppt/viewProps.xml",
        "ppt/media/image1.png",
        "ppt/media/image2.png",
      ].sort(),
    );

    // 所有 .rels 的目标都存在（zip 条目名闭合）
    for (const path of names.filter((name) => name.endsWith(".rels"))) {
      for (const rel of relsOf(entries, path)) {
        const target = relTargetPath(path, rel.target);
        expect(entries[target], `${path} → ${rel.target}`).toBeDefined();
      }
    }
    // 每个 XML part 都有 XML 声明
    for (const path of names.filter((name) => name.endsWith(".xml"))) {
      expect(strFromU8(entries[path]!), path).toMatch(/^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>/);
    }

    expect([...entries["ppt/media/image1.png"]!]).toEqual([...PNG_A]);
    expect([...entries["ppt/media/image2.png"]!]).toEqual([...PNG_B]);
    // PNG 只存储，不压缩字节流
    expect(entries["ppt/media/image1.png"]!.length).toBe(PNG_A.length);

    const contentTypes = strFromU8(entries["[Content_Types].xml"]!);
    expect(contentTypes).toContain('Extension="png" ContentType="image/png"');
    expect(contentTypes).toContain('PartName="/ppt/slides/slide1.xml"');
    expect(contentTypes).toContain('PartName="/ppt/slides/slide2.xml"');
    expect(contentTypes).toContain('PartName="/ppt/slideMasters/slideMaster1.xml"');
    expect(contentTypes).toContain('PartName="/ppt/slideLayouts/slideLayout1.xml"');
    expect(contentTypes).toContain('PartName="/ppt/theme/theme1.xml"');

    const app = strFromU8(entries["docProps/app.xml"]!);
    expect(app).toContain("<Slides>2</Slides>");
  });

  it("slide 尺寸、顺序与图片关系正确，图片位置按 contain 计算", () => {
    const bytes = buildPptx(twoSlides(), SLIDE_16_9);
    const entries = unzipSync(bytes);

    const presentation = strFromU8(entries["ppt/presentation.xml"]!);
    expect(presentation).toContain('<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>');
    expect(presentation).toContain('<p:sldId id="256" r:id="rId2"/>');
    expect(presentation).toContain('<p:sldId id="257" r:id="rId3"/>');

    const slide1 = strFromU8(entries["ppt/slides/slide1.xml"]!);
    const rect1 = containRect({ width: 1440, height: 810 }, SLIDE_16_9);
    expect(slide1).toContain(`<a:off x="${rect1.x}" y="${rect1.y}"/><a:ext cx="${rect1.width}" cy="${rect1.height}"/>`);
    expect(slide1).toContain('<a:blip r:embed="rId2"/>');
    expect(slide1).toContain('name="Slide 1"');

    const slide2 = strFromU8(entries["ppt/slides/slide2.xml"]!);
    const rect2 = containRect({ width: 1000, height: 1000 }, SLIDE_16_9);
    expect(rect2).toEqual({ x: 2667000, y: 0, width: 6858000, height: 6858000 });
    expect(slide2).toContain(`<a:off x="${rect2.x}" y="${rect2.y}"/><a:ext cx="${rect2.width}" cy="${rect2.height}"/>`);

    expect(relsOf(entries, "ppt/slides/_rels/slide1.xml.rels")).toEqual([
      { id: "rId1", target: "../slideLayouts/slideLayout1.xml" },
      { id: "rId2", target: "../media/image1.png" },
    ]);
    expect(relsOf(entries, "ppt/slides/_rels/slide2.xml.rels")).toEqual([
      { id: "rId1", target: "../slideLayouts/slideLayout1.xml" },
      { id: "rId2", target: "../media/image2.png" },
    ]);
  });

  it("跟随页面的自定义尺寸写入 sldSz，type 为 custom", () => {
    const page = { width: 1440, height: 810 };
    const size = slideSizeOf("follow", [page])!;
    const entries = unzipSync(buildPptx([{ png: PNG_A, page }], size));
    const presentation = strFromU8(entries["ppt/presentation.xml"]!);
    expect(presentation).toContain(
      `<p:sldSz cx="${1440 * EMU_PER_PX}" cy="${810 * EMU_PER_PX}" type="custom"/>`,
    );
  });

  it("输出确定性：跨秒调用得到完全相同的字节，ZIP 头使用固定时间", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 0, 0, 0));
      const a = buildPptx(twoSlides(), SLIDE_16_9);
      // 跨秒（旧实现会因此产出不同本地头 / 中央目录时间）
      vi.setSystemTime(new Date(2026, 0, 1, 0, 0, 7));
      const b = buildPptx(twoSlides(), SLIDE_16_9);
      expect([...a]).toEqual([...b]);

      // 第一个本地文件头的时间 / 日期 = PPTX_ZIP_MTIME 的 DOS 值
      const view = new DataView(a.buffer, a.byteOffset, a.byteLength);
      const expectedDate = ((PPTX_ZIP_MTIME.getFullYear() - 1980) << 9) | ((PPTX_ZIP_MTIME.getMonth() + 1) << 5) | PPTX_ZIP_MTIME.getDate();
      expect(view.getUint16(10, true)).toBe(
        (PPTX_ZIP_MTIME.getHours() << 11) | (PPTX_ZIP_MTIME.getMinutes() << 5) | (PPTX_ZIP_MTIME.getSeconds() >> 1),
      );
      expect(view.getUint16(12, true)).toBe(expectedDate);
    } finally {
      vi.useRealTimers();
    }
  });

  it("没有幻灯片或图片为空时拒绝打包", () => {
    expect(() => buildPptx([], SLIDE_16_9)).toThrow();
    expect(() => buildPptx([{ png: new Uint8Array(0), page: { width: 100, height: 100 } }], SLIDE_16_9)).toThrow();
    expect(() => buildPptx(twoSlides(), { cx: 0, cy: 100 })).toThrow();
  });
});

function dataUrlOf(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

function makeDoc(pages: { name: string; width: number; height: number }[]): { doc: DocState; pageIds: string[] } {
  const doc = createEmptyDoc();
  const pageIds: string[] = [];
  for (const spec of pages) {
    const page = createNode("page", { name: spec.name, width: spec.width, height: spec.height });
    doc.nodes[page.id] = page;
    doc.rootIds.push(page.id);
    pageIds.push(page.id);
  }
  return { doc, pageIds };
}

function addImage(doc: DocState, pageId: string, sourceUrl: string): string {
  const node = createNode("image", {
    parentId: pageId,
    name: sourceUrl,
    image: { sourceUrl, naturalWidth: 100, naturalHeight: 100 },
  });
  doc.nodes[node.id] = node;
  doc.nodes[pageId]!.children.push(node.id);
  return node.id;
}

function baseDeps(overrides: Partial<PptxExportRunDeps> & Pick<PptxExportRunDeps, "doc" | "pageIds">): PptxExportRunDeps {
  return {
    ratio: "16:9",
    suggestedName: "稿.pptx",
    waitFonts: vi.fn(async () => undefined),
    ensureAsset: vi.fn(async () => ({})),
    ensureLinked: vi.fn(async () => ({})),
    renderPage: vi.fn(async () => dataUrlOf(PNG_A)),
    save: vi.fn(async () => ({ status: "ok" as const, name: "稿.pptx" })),
    ...overrides,
  };
}

describe("PPTX 导出流程（注入假依赖）", () => {
  it("按给定页序渲染、报告进度并把 PNG 原样打进 PPTX", async () => {
    const { doc, pageIds } = makeDoc([
      { name: "A", width: 1440, height: 810 },
      { name: "B", width: 1000, height: 1000 },
    ]);
    const progress: string[] = [];
    const saves: { suggestedName: string; bytes: Uint8Array; format: string }[] = [];
    const deps = baseDeps({
      doc,
      pageIds: [pageIds[1]!, pageIds[0]!],
      renderPage: vi.fn(async (pageId) => dataUrlOf(pageId === pageIds[1] ? PNG_B : PNG_A)),
      save: vi.fn(async (request) => {
        saves.push(request);
        return { status: "ok" as const, name: "稿.pptx" };
      }),
      onProgress: (current, total) => progress.push(`${current}/${total}`),
    });

    const result = await runPptxExport(deps);
    expect(result).toMatchObject({ status: "ok", name: "稿.pptx", linkedFailed: 0, pages: 2 });
    expect(result.status === "ok" && result.bytes).toBeGreaterThan(0);
    expect(progress).toEqual(["1/2", "2/2"]);
    expect(deps.waitFonts).toHaveBeenCalledOnce();
    expect(deps.renderPage).toHaveBeenNthCalledWith(1, pageIds[1]);
    expect(deps.renderPage).toHaveBeenNthCalledWith(2, pageIds[0]);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.suggestedName).toBe("稿.pptx");
    expect(saves[0]!.format).toBe("pptx");

    const entries = unzipSync(saves[0]!.bytes);
    expect([...entries["ppt/media/image1.png"]!]).toEqual([...PNG_B]);
    expect([...entries["ppt/media/image2.png"]!]).toEqual([...PNG_A]);
    const slide1 = strFromU8(entries["ppt/slides/slide1.xml"]!);
    expect(slide1).toContain(`<a:off x="2667000" y="0"/><a:ext cx="6858000" cy="6858000"/>`);
  });

  it("链接图抓取失败只计数不阻断导出；嵌入图与链接图都只预载一次", async () => {
    const { doc, pageIds } = makeDoc([
      { name: "A", width: 1440, height: 810 },
      { name: "B", width: 1440, height: 810 },
    ]);
    addImage(doc, pageIds[0]!, "https://example.com/ok.png");
    addImage(doc, pageIds[0]!, "https://example.com/bad.png");
    addImage(doc, pageIds[1]!, "https://example.com/ok.png");
    const ensureLinked = vi.fn(async (url: string) => (url.endsWith("bad.png") ? null : {}));
    const deps = baseDeps({ doc, pageIds, ensureLinked });

    const result = await runPptxExport(deps);
    expect(result).toMatchObject({ status: "ok", linkedFailed: 1, pages: 2 });
    expect(ensureLinked).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it("超过 80M 像素护栏时整份中止：不渲染、不保存", async () => {
    const { doc, pageIds } = makeDoc([
      { name: "正常", width: 1440, height: 810 },
      { name: "巨型", width: 6000, height: 6000 },
    ]);
    const deps = baseDeps({ doc, pageIds });
    const result = await runPptxExport(deps);
    expect(result).toMatchObject({ status: "error", failure: { code: "too-large", page: 2 } });
    expect(deps.renderPage).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("渲染失败 / 空图 / 非法 data URL 都中止且不保存", async () => {
    const { doc, pageIds } = makeDoc([
      { name: "A", width: 1440, height: 810 },
      { name: "B", width: 1440, height: 810 },
    ]);
    for (const [renderPage, expectedPage] of [
      [vi.fn(async () => ""), 1],
      [vi.fn(async () => "not-a-data-url"), 1],
      [
        vi.fn(async (pageId: string) => {
          if (pageId === pageIds[1]) throw new Error("boom");
          return dataUrlOf(PNG_A);
        }),
        2,
      ],
    ] as const) {
      const deps = baseDeps({ doc, pageIds, renderPage: renderPage as PptxExportRunDeps["renderPage"] });
      const result = await runPptxExport(deps);
      expect(result).toMatchObject({ status: "error", failure: { code: "render-failed", page: expectedPage } });
      expect(deps.save).not.toHaveBeenCalled();
    }
  });

  it("页面为空 / 页面不存在 / 混合尺寸跟随页面不可用都在渲染前失败", async () => {
    const { doc, pageIds } = makeDoc([
      { name: "A", width: 1440, height: 810 },
      { name: "B", width: 1000, height: 1000 },
    ]);
    expect(await runPptxExport(baseDeps({ doc, pageIds: [] }))).toMatchObject({
      status: "error",
      failure: { code: "no-pages" },
    });
    expect(await runPptxExport(baseDeps({ doc, pageIds: [pageIds[0]!, "missing"] }))).toMatchObject({
      status: "error",
      failure: { code: "missing-page" },
    });
    const follow = baseDeps({ doc, pageIds, ratio: "follow" });
    expect(await runPptxExport(follow)).toMatchObject({
      status: "error",
      failure: { code: "follow-unavailable" },
    });
    expect(follow.renderPage).not.toHaveBeenCalled();
  });

  it("字体等待失败不阻断导出：退回可用字体继续渲染与保存", async () => {
    const { doc, pageIds } = makeDoc([{ name: "A", width: 1440, height: 810 }]);
    const deps = baseDeps({
      doc,
      pageIds,
      waitFonts: vi.fn(async () => {
        throw new Error("font load rejected");
      }),
    });
    const result = await runPptxExport(deps);
    expect(result).toMatchObject({ status: "ok", pages: 1 });
    expect(deps.renderPage).toHaveBeenCalledOnce();
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it("保存取消静默保留链接图失败数；保存报错把主进程文案带回", async () => {
    const { doc, pageIds } = makeDoc([{ name: "A", width: 1440, height: 810 }]);
    const canceled = await runPptxExport(
      baseDeps({ doc, pageIds, save: vi.fn(async () => ({ status: "canceled" as const })) }),
    );
    expect(canceled).toMatchObject({ status: "canceled", pages: 1 });

    const failed = await runPptxExport(
      baseDeps({
        doc,
        pageIds,
        save: vi.fn(async () => ({ status: "error" as const, message: "写入失败" })),
      }),
    );
    expect(failed).toMatchObject({ status: "error", failure: { code: "save", message: "写入失败" } });
  });
});
