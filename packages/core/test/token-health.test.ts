import { describe, expect, it } from "vitest";
import { createDocWithPage, createNode, DocStore, tokenHealth } from "../src";

function store() {
  return new DocStore(createDocWithPage("P"));
}

describe("Token 健康检查", () => {
  it("没有问题返回空数组", () => {
    const s = store();
    s.doc.tokens["color/a"] = { type: "color", values: { light: "#111111", dark: "#eeeeee" } };
    expect(tokenHealth(s.doc)).toEqual([]);
  });

  it("别名成环报 TOKEN_ALIAS_CYCLE，断链报 TOKEN_MISSING 并带链路", () => {
    const s = store();
    s.doc.tokens["color/a"] = { type: "color", values: { light: { alias: "color/b" } } };
    s.doc.tokens["color/b"] = { type: "color", values: { light: { alias: "color/a" } } };
    s.doc.tokens["color/c"] = { type: "color", values: { light: { alias: "color/gone" } } };
    const health = tokenHealth(s.doc);
    expect(health.find((h) => h.path === "color/a")?.code).toBe("TOKEN_ALIAS_CYCLE");
    const missing = health.find((h) => h.path === "color/c");
    expect(missing?.code).toBe("TOKEN_MISSING");
    expect(missing?.detail).toContain("color/c → color/gone");
  });

  it("别名指向不同类型报 TOKEN_TYPE", () => {
    const s = store();
    s.doc.tokens["size/body"] = { type: "number", values: { light: 16 } };
    s.doc.tokens["color/a"] = { type: "color", values: { light: { alias: "size/body" } } };
    expect(tokenHealth(s.doc).find((h) => h.path === "color/a")?.code).toBe("TOKEN_TYPE");
  });

  it("深色画板引用但没有深色列：提示级 TOKEN_DARK_MISSING；没被深色用到就不报", () => {
    const s = store();
    const pageId = s.doc.rootIds[0];
    s.doc.tokens["color/used"] = { type: "color", values: { light: "#ffffff" } };
    s.doc.tokens["color/unused"] = { type: "color", values: { light: "#ffffff" } };
    const dark = createNode("frame", { name: "dark", themeMode: "dark" });
    const rect = createNode("rect", { name: "r", style: { fill: { token: "color/used" } } });
    s.apply({ type: "node.create", params: { nodes: [dark], parentId: pageId } });
    s.apply({ type: "node.create", params: { nodes: [rect], parentId: dark.id } });

    const health = tokenHealth(s.doc);
    expect(health.filter((h) => h.code === "TOKEN_DARK_MISSING").map((h) => h.path)).toEqual(["color/used"]);
  });

  it("别名 Token 缺深色列不算问题（别名模式无关，目标自己的深色列照样生效）", () => {
    const s = store();
    const pageId = s.doc.rootIds[0];
    s.doc.tokens["color/base"] = { type: "color", values: { light: "#111111", dark: "#eeeeee" } };
    s.doc.tokens["color/alias"] = { type: "color", values: { light: { alias: "color/base" } } };
    const frame = createNode("frame", { name: "dark", themeMode: "dark" });
    const rect = createNode("rect", { name: "r", style: { fill: { token: "color/alias" } } });
    s.apply({ type: "node.create", params: { nodes: [frame], parentId: pageId } });
    s.apply({ type: "node.create", params: { nodes: [rect], parentId: frame.id } });
    expect(tokenHealth(s.doc).filter((h) => h.code === "TOKEN_DARK_MISSING")).toEqual([]);
  });

  it("数值 Token 不会被报「缺深色列」（它本来就不支持多模式）", () => {
    const s = store();
    const pageId = s.doc.rootIds[0];
    s.doc.tokens["size/body"] = { type: "number", values: { light: 16 } };
    const frame = createNode("frame", { name: "dark", themeMode: "dark" });
    const text = createNode("text", { name: "t", style: { fontSizeToken: "size/body" } });
    s.apply({ type: "node.create", params: { nodes: [frame], parentId: pageId } });
    s.apply({ type: "node.create", params: { nodes: [text], parentId: frame.id } });
    expect(tokenHealth(s.doc).filter((h) => h.code === "TOKEN_DARK_MISSING")).toEqual([]);
  });

  it("深色画板在文档默认深色下也算（页面没写 themeMode 时跟 defaultTheme）", () => {
    const s = store();
    s.doc.defaultTheme = "dark";
    const pageId = s.doc.rootIds[0];
    s.doc.tokens["color/bg"] = { type: "color", values: { light: "#ffffff" } };
    const rect = createNode("rect", { name: "r", style: { fill: { token: "color/bg" } } });
    s.apply({ type: "node.create", params: { nodes: [rect], parentId: pageId } });
    expect(tokenHealth(s.doc).map((h) => h.code)).toContain("TOKEN_DARK_MISSING");
  });
});

describe("doc.setDefaultTheme", () => {
  it("可撤销，并标记文档级变更", () => {
    const s = store();
    s.apply({ type: "doc.setDefaultTheme", params: { value: "dark" } });
    expect(s.doc.defaultTheme).toBe("dark");
    s.undo();
    expect(s.doc.defaultTheme).toBe("light");
    s.redo();
    expect(s.doc.defaultTheme).toBe("dark");
  });
});

describe("Token 健康检查：坏数据不炸", () => {
  it("条目缺 values（手改坏 / 半迁移）时不抛错，按没有值处理", () => {
    const s = store();
    // 故意塞一个没有 values 的条目：面板 / get_tokens.health 不能因此整块抛错
    (s.doc.tokens as Record<string, unknown>)["color/broken"] = { type: "color" };
    expect(() => tokenHealth(s.doc)).not.toThrow();
    expect(tokenHealth(s.doc).filter((h) => h.path === "color/broken")).toEqual([]);
  });

  it("重设坏条目的值能把它修好，不抛 TypeError", () => {
    const s = store();
    (s.doc.tokens as Record<string, unknown>)["color/broken"] = { type: "color" };
    expect(() =>
      s.apply({ type: "token.define", params: { path: "color/broken", tokenType: "color", value: "#123456" } }),
    ).not.toThrow();
    expect(s.doc.tokens["color/broken"]).toEqual({ type: "color", values: { light: "#123456" } });
  });

  it("删一条连值都没有的坏条目：报可读错误、Token 与撤销栈都不动", () => {
    const s = store();
    (s.doc.tokens as Record<string, unknown>)["color/broken"] = { type: "color" };
    expect(() => s.apply({ type: "token.delete", params: { path: "color/broken" } })).toThrow(
      /core\.token\.invalidEntry/,
    );
    // 关键：没有"删掉一半再抛错"——条目还在，也没有多出一笔撤销
    expect(s.doc.tokens["color/broken"]).toEqual({ type: "color" });
    expect(s.canUndo).toBe(false);
  });
});
