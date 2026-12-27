import { describe, expect, it, vi } from "vitest";
import { createEmptyDoc, createNode } from "@sqraft/core";
import type { FontToEotRequest, FontToEotResult } from "../../shared/ipc";
import {
  clearPreparedFontsCacheForTests,
  loadGeistFontBytes,
  prepareEmbeddedFonts,
  resolveEmbeddedFonts,
} from "./pptx-fonts";
import { planPptxEditable } from "./pptx-editable-plan";

const fontState = vi.hoisted(() => ({
  records: [] as { family: string; weight: number; style: "normal" | "italic"; bytes: Uint8Array; assetId: string; mime: string }[],
}));

vi.mock("../fonts", () => ({
  allFonts: () => fontState.records,
}));

const measure = (text: string): number => [...text].length * 10;

function planWithText(style: Record<string, unknown> = {}, family?: string) {
  const doc = createEmptyDoc();
  const page = createNode("page", { name: "P1", width: 1440, height: 810 });
  doc.nodes[page.id] = page;
  doc.rootIds.push(page.id);
  const text = createNode("text", {
    name: "T",
    parentId: page.id,
    width: 200,
    height: 40,
    text: "Hello",
    style: { fontSize: 20, ...style },
  });
  doc.nodes[text.id] = text;
  page.children.push(text.id);
  if (family) {
    doc.fonts = [{ assetId: "f1", family, weight: 400, style: "normal", mime: "font/ttf" }];
  }
  const plan = planPptxEditable({
    doc,
    pageIds: [page.id],
    ratio: "16:9",
    embedFonts: true,
    measure,
  });
  return { doc, plan, text };
}

function okResult(request: FontToEotRequest, mark = 1): FontToEotResult {
  return {
    results: request.items.map((item, index) => ({
      family: item.family,
      weight: item.weight,
      italic: item.italic,
      ok: true,
      fntdata: new Uint8Array([mark, index]),
    })),
  };
}

describe("字体嵌入解析（渲染层）", () => {
  it("默认字体：Geist 走字节、PingFang 走系统解析；成功槽位写回字体部件", async () => {
    fontState.records = [];
    const { doc, plan } = planWithText();
    const seen: FontToEotRequest[] = [];
    const result = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => new Uint8Array([10, 11]),
      toEot: async (request) => {
        seen.push(request);
        return okResult(request);
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.items).toEqual([
      { family: "Geist Variable", weight: 400, italic: false, bytes: new Uint8Array([10, 11]) },
      { family: "PingFang SC", weight: 400, italic: false },
    ]);
    expect(result.embeddedFamilies).toEqual(["Geist Variable", "PingFang SC"]);
    expect(result.failedFamilies).toEqual([]);
    expect(result.fonts.map((part) => part.family)).toEqual(["Geist Variable", "PingFang SC"]);
    expect(result.fonts[0]!.regular).toEqual(new Uint8Array([1, 0]));
    expect(result.fonts[1]!.regular).toEqual(new Uint8Array([1, 1]));
    expect(result.embeddedBytes).toBe(4);
  });

  it("字重 >=600 且斜体映射到 boldItalic 槽位并向转换请求带对字重/斜体", async () => {
    fontState.records = [];
    const { doc, plan } = planWithText({ fontWeight: 700, fontStyle: "italic" });
    const seen: FontToEotRequest[] = [];
    const result = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => new Uint8Array([10, 11]),
      toEot: async (request) => {
        seen.push(request);
        return okResult(request);
      },
    });
    const geistItem = seen[0]!.items.find((item) => item.family === "Geist Variable")!;
    expect(geistItem).toMatchObject({ weight: 700, italic: true });
    expect(result.fonts.find((part) => part.family === "Geist Variable")!.boldItalic).toEqual(
      new Uint8Array([1, 0]),
    );
  });

  it("文档内嵌字体优先：按族名和最近字重/样式取字节", async () => {
    const regular = { family: "Acme", weight: 400, style: "normal" as const, bytes: new Uint8Array([7, 7]), assetId: "a", mime: "font/ttf" };
    const bold = { family: "Acme", weight: 700, style: "normal" as const, bytes: new Uint8Array([8, 8, 8]), assetId: "b", mime: "font/ttf" };
    fontState.records = [regular, bold];
    const { doc, plan } = planWithText({ fontFamily: "'Acme', sans-serif", fontWeight: 700 }, "Acme");
    const seen: FontToEotRequest[] = [];
    const result = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => null,
      toEot: async (request) => {
        seen.push(request);
        return okResult(request);
      },
    });
    expect(seen[0]!.items).toHaveLength(1);
    expect(seen[0]!.items[0]).toMatchObject({ family: "Acme", bytes: bold.bytes, weight: 700 });
    expect(result.embeddedFamilies).toEqual(["Acme"]);
    expect(result.fonts[0]!.bold).toBeDefined();
  });

  it("Geist 字节取不到时该族进回退清单，不影响系统字体请求", async () => {
    fontState.records = [];
    const { doc, plan } = planWithText();
    const seen: FontToEotRequest[] = [];
    const result = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => null,
      toEot: async (request) => {
        seen.push(request);
        return okResult(request);
      },
    });
    expect(seen[0]!.items.map((item) => item.family)).toEqual(["PingFang SC"]);
    expect(result.failedFamilies).toEqual(["Geist Variable"]);
    expect(result.embeddedFamilies).toEqual(["PingFang SC"]);
  });

  it("单项失败并入 failedFamilies；整批 IPC 抛错则全部记回退", async () => {
    fontState.records = [];
    const { doc, plan } = planWithText();
    const partial = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => new Uint8Array([1]),
      toEot: async (request) => ({
        results: request.items.map((item) => ({
          family: item.family,
          weight: item.weight,
          italic: item.italic,
          ok: item.family === "Geist Variable",
          fntdata: item.family === "Geist Variable" ? new Uint8Array([4]) : undefined,
          reason: item.family === "Geist Variable" ? undefined : "not-found",
        })),
      }),
    });
    expect(partial.embeddedFamilies).toEqual(["Geist Variable"]);
    expect(partial.failedFamilies).toEqual(["PingFang SC"]);

    const allFail = await resolveEmbeddedFonts(doc, plan, {
      loadGeist: async () => new Uint8Array([1]),
      toEot: async () => {
        throw new Error("IPC down");
      },
    });
    expect(allFail.fonts).toEqual([]);
    expect(allFail.embeddedFamilies).toEqual([]);
    expect(allFail.failedFamilies).toEqual(["Geist Variable", "PingFang SC"]);
  });

  it("prepareEmbeddedFonts 缓存：预检与导出共用同一次转换结果，失败结果也缓存", async () => {
    clearPreparedFontsCacheForTests();
    fontState.records = [];
    const { doc, plan } = planWithText();
    let calls = 0;
    const deps = {
      loadGeist: async () => new Uint8Array([9, 9]),
      toEot: async (request: FontToEotRequest) => {
        calls += 1;
        return {
          results: request.items.map((item) => ({
            family: item.family,
            weight: item.weight,
            italic: item.italic,
            ok: item.family === "Geist Variable",
            fntdata: item.family === "Geist Variable" ? new Uint8Array([1, 2, 3]) : undefined,
            reason: item.family === "Geist Variable" ? undefined : "not-found",
          })),
        };
      },
    };
    const first = await prepareEmbeddedFonts(doc, plan, deps);
    const second = await prepareEmbeddedFonts(doc, plan, deps);
    expect(calls).toBe(1);
    expect(second).toBe(first);
    expect(first.embeddedFamilies).toEqual(["Geist Variable"]);
    expect(first.failedFamilies).toEqual(["PingFang SC"]);
    expect(first.embeddedBytes).toBe(3);

    // 不同文档（候选集合变化）触发新的准备
    const { doc: doc2, plan: plan2 } = planWithText({ fontFamily: "Arial, sans-serif" });
    await prepareEmbeddedFonts(doc2, plan2, deps);
    expect(calls).toBe(2);
    clearPreparedFontsCacheForTests();
  });

  it("内联的 Geist 字体资源可解码出完整字节", async () => {
    const bytes = await loadGeistFontBytes(false);
    expect(bytes).not.toBeNull();
    expect(bytes!.length).toBeGreaterThan(100000);
    const italic = await loadGeistFontBytes(true);
    expect(italic).not.toBeNull();
    expect(italic!.length).toBeGreaterThan(100000);
  });
});
