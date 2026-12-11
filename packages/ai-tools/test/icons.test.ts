import { describe, expect, it } from "vitest";
import { DocStore, call, createDocWithPage, firstPageId, makeExecutor } from "./helpers";

describe("AI 工具：内置图标库", () => {
  it("search_icons 把关键词、上限与分类交给宿主", async () => {
    const store = new DocStore(createDocWithPage());
    const calls: unknown[] = [];
    const run = makeExecutor(store, async () => "", undefined, undefined, {
      searchIcons: async (request) => {
        calls.push(request);
        return {
          library: "lucide-static@1.87.0",
          total: 1,
          icons: [{ name: "search", tags: ["find", "magnifier"] }],
        };
      },
    });
    const result = await call(run, "search_icons", { query: " 搜索 ", limit: 500, category: "actions" });
    expect(calls).toEqual([{ query: "搜索", limit: 100, category: "actions" }]);
    expect(result).toMatchObject({ ok: true, total: 1, icons: [{ name: "search" }] });
  });

  it("search_icons 拒绝空关键词与未知分类", async () => {
    const store = new DocStore(createDocWithPage());
    const run = makeExecutor(store, async () => "", undefined, undefined, {
      searchIcons: async () => ({ library: "x", total: 0, icons: [] }),
    });
    await expect(run("search_icons", { query: "   " })).rejects.toThrow(/query/);
    await expect(run("search_icons", { query: "x", category: "nope" })).rejects.toThrow(/category/);
  });

  it("search_icons 没有匹配时给出可执行提示", async () => {
    const store = new DocStore(createDocWithPage());
    const run = makeExecutor(store, async () => "", undefined, undefined, {
      searchIcons: async () => ({ library: "x", total: 0, icons: [] }),
    });
    const result = await call(run, "search_icons", { query: "没有这个图标" });
    expect(result.hint).toMatch(/shorter English keyword/);
  });

  it("insert_icon 默认 24、默认活动页，并把结果写回", async () => {
    const doc = createDocWithPage();
    const store = new DocStore(doc);
    const pageId = firstPageId(store.doc)!;
    const requests: unknown[] = [];
    const run = makeExecutor(store, async () => "", () => pageId, undefined, {
      insertIcon: async (request) => {
        requests.push(request);
        return { ok: true, frameId: "frame-1", width: request.size, height: request.size };
      },
    });
    const result = await call(run, "insert_icon", { name: "search" });
    expect(requests).toEqual([{ name: "search", size: 24, pageId, parentId: undefined, x: undefined, y: undefined }]);
    expect(result).toMatchObject({ ok: true, frameId: "frame-1", width: 24, height: 24 });
  });

  it("insert_icon 校验尺寸并翻译不认识的图标名", async () => {
    const store = new DocStore(createDocWithPage());
    const pageId = firstPageId(store.doc)!;
    const run = makeExecutor(store, async () => "", () => pageId, undefined, {
      insertIcon: async () => ({ ok: false, reason: "unknown-icon" }),
    });
    await expect(run("insert_icon", { name: "search", size: 2 })).rejects.toThrow(/size/);
    await expect(run("insert_icon", { name: "nope" })).rejects.toThrow(/search_icons/);
  });

  it("没有页面时明确要求先建页", async () => {
    const store = new DocStore({ ...createDocWithPage(), rootIds: [], nodes: {} });
    const run = makeExecutor(store, async () => "", () => null, undefined, {
      insertIcon: async () => ({ ok: true, frameId: "f", width: 24, height: 24 }),
    });
    await expect(run("insert_icon", { name: "search" })).rejects.toThrow(/page/);
  });
});
