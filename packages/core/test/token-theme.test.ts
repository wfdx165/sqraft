import { describe, expect, it } from "vitest";
import {
  checkTokenAlias,
  CURRENT_FORMAT_VERSION,
  DocStore,
  MAX_TOKEN_ALIAS_DEPTH,
  createDocWithPage,
  createNode,
  diagnose,
  migrateDoc,
  resolveNumberToken,
  resolvePaint,
  resolvePaintSpec,
  resolveTokenValue,
  themeOf,
  tokenValueOf,
  type DocNode,
  type DocState,
  type GradientValue,
  type TokenEntry,
} from "../src";

const GRADIENT: GradientValue = {
  type: "linear",
  from: { x: 0, y: 0.5 },
  to: { x: 1, y: 0.5 },
  stops: [
    { offset: 0, color: { token: "color/a" } },
    { offset: 1, color: { value: "#ffffff" } },
  ],
};

/** 一个 v12 形状的文档：token 还是单值 `value`，用来验证迁移。 */
function legacyDoc(): DocState {
  const page = createNode("page", { width: 800, height: 600 });
  const frame = createNode("frame", { name: "深色画板" });
  const rect = createNode("rect", {
    name: "R",
    style: {
      fill: { token: "color/a" },
      fontSize: 12,
      fontSizeToken: "size/body",
      cornerRadius: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
      cornerRadiusTokens: { topLeft: "radius/sm" },
    },
  });
  rect.parentId = frame.id;
  frame.parentId = page.id;
  frame.children = [rect.id];
  page.children = [frame.id];
  const doc: DocState = {
    version: 1,
    formatVersion: 12,
    rootIds: [page.id],
    nodes: { [page.id]: page, [frame.id]: frame, [rect.id]: rect },
    tokens: {
      "color/a": { type: "color", value: "#3366ff" } as unknown as TokenEntry,
      "size/body": { type: "number", value: 18 } as unknown as TokenEntry,
      "radius/sm": { type: "number", value: 6 } as unknown as TokenEntry,
      "gradient/g": { type: "gradient", value: GRADIENT } as unknown as TokenEntry,
    } as Record<string, TokenEntry>,
  };
  return doc;
}

describe("Token 主题：迁移到当前版本", () => {
  it("单值搬进 light 列，不补 dark、不注入默认色", () => {
    const doc = migrateDoc(legacyDoc(), 12);
    expect(doc.formatVersion).toBe(CURRENT_FORMAT_VERSION);
    expect(doc.tokens["color/a"]).toEqual({ type: "color", values: { light: "#3366ff" } });
    expect(doc.tokens["size/body"]).toEqual({ type: "number", values: { light: 18 } });
    expect((doc.tokens["color/a"] as TokenEntry).values.dark).toBeUndefined();
    expect(doc.defaultTheme).toBe("light");
  });

  it("格式 13（page groups 那一版）的稿子也必须迁移 Token", () => {
    // 13 被 page groups 占用：在 main 上保存过的稿子是 13 + 单值 Token。
    // 若 Token 迁移仍挂在 `version < 13`，这些稿子会整段跳过，Token 填充全变洋红。
    const doc = legacyDoc();
    doc.formatVersion = 13;
    doc.pageGroups = [];
    const migrated = migrateDoc(doc, 13);
    expect(migrated.formatVersion).toBe(CURRENT_FORMAT_VERSION);
    expect(migrated.tokens["color/a"]).toEqual({ type: "color", values: { light: "#3366ff" } });
    const rect = Object.values(migrated.nodes).find((n) => n.name === "R") as DocNode;
    expect(resolvePaint(migrated, rect.style.fill)).toBe("#3366ff");
  });

  it("迁移后每个节点的解析结果与迁移前逐字段一致", () => {
    const doc = migrateDoc(legacyDoc(), 12);
    const rect = Object.values(doc.nodes).find((n) => n.name === "R") as DocNode;
    // 迁移前这些字面量就是"外观"，迁移后必须一模一样
    expect(resolvePaint(doc, rect.style.fill)).toBe("#3366ff");
    expect(resolveNumberToken(doc, rect.style.fontSizeToken, rect.style.fontSize)).toBe(18);
    expect(resolveNumberToken(doc, rect.style.cornerRadiusTokens?.topLeft, 0)).toBe(6);
    expect(resolvePaintSpec(doc, { token: "gradient/g" })).toMatchObject({
      type: "gradient",
      gradient: { stops: [{ color: "#3366ff" }, { color: "#ffffff" }] },
    });
  });

  it("幂等：迁移过的文档再迁移一次不变", () => {
    const doc = migrateDoc(legacyDoc(), 12);
    const snapshot = JSON.stringify(doc);
    migrateDoc(doc, CURRENT_FORMAT_VERSION);
    expect(JSON.stringify(doc)).toBe(snapshot);
  });
});

describe("Token 主题：取值与回退", () => {
  it("dark 缺省回退 light，显式 dark 覆盖", () => {
    const doc = createDocWithPage();
    doc.tokens["color/bg"] = { type: "color", values: { light: "#ffffff" } };
    doc.tokens["color/fg"] = { type: "color", values: { light: "#111111", dark: "#eeeeee" } };
    expect(resolvePaint(doc, { token: "color/bg" }, "dark")).toBe("#ffffff");
    expect(resolvePaint(doc, { token: "color/fg" }, "dark")).toBe("#eeeeee");
    expect(resolvePaint(doc, { token: "color/fg" })).toBe("#111111");
  });

  it("themeOf：就近祖先 → defaultTheme → light", () => {
    const doc = createDocWithPage("P");
    const pageId = doc.rootIds[0];
    const page = doc.nodes[pageId];
    const outer = createNode("frame", { name: "outer", themeMode: "dark" });
    const inner = createNode("frame", { name: "inner" });
    const leaf = createNode("rect", { name: "leaf" });
    outer.parentId = pageId;
    inner.parentId = outer.id;
    leaf.parentId = inner.id;
    outer.children = [inner.id];
    inner.children = [leaf.id];
    page.children = [outer.id];
    Object.assign(doc.nodes, { [outer.id]: outer, [inner.id]: inner, [leaf.id]: leaf });

    expect(themeOf(doc, leaf.id)).toBe("dark");
    inner.themeMode = "light";
    expect(themeOf(doc, leaf.id)).toBe("light");
    expect(themeOf(doc, outer.id)).toBe("dark");
    delete outer.themeMode;
    delete inner.themeMode;
    expect(themeOf(doc, leaf.id)).toBe("light");
    doc.defaultTheme = "dark";
    expect(themeOf(doc, leaf.id)).toBe("dark");
    expect(themeOf(doc, null)).toBe("dark");
  });

  it("页面自身的 themeMode 对整页生效", () => {
    const doc = createDocWithPage("P");
    const page = doc.nodes[doc.rootIds[0]];
    page.themeMode = "dark";
    doc.tokens["color/bg"] = { type: "color", values: { light: "#ffffff", dark: "#000000" } };
    expect(themeOf(doc, page.children[0] ?? page.id)).toBe("dark");
  });
});

describe("Token 主题：别名", () => {
  it("同类型别名解析到最终值，并给出链路", () => {
    const doc = createDocWithPage();
    doc.tokens["color/base"] = { type: "color", values: { light: "#3366ff" } };
    doc.tokens["color/primary"] = { type: "color", values: { light: { alias: "color/base" } } };
    doc.tokens["color/brand"] = { type: "color", values: { light: { alias: "color/primary" } } };
    const resolved = resolveTokenValue(doc, "color/brand");
    expect(resolved).toMatchObject({
      kind: "value",
      value: "#3366ff",
      via: ["color/brand", "color/primary", "color/base"],
    });
    expect(resolvePaint(doc, { token: "color/brand" })).toBe("#3366ff");
  });

  it("别名逐模式独立", () => {
    const doc = createDocWithPage();
    doc.tokens["color/ink"] = { type: "color", values: { light: "#111111", dark: "#eeeeee" } };
    doc.tokens["color/text"] = {
      type: "color",
      values: { light: { alias: "color/ink" }, dark: { alias: "color/ink" } },
    };
    expect(resolvePaint(doc, { token: "color/text" }, "light")).toBe("#111111");
    expect(resolvePaint(doc, { token: "color/text" }, "dark")).toBe("#eeeeee");
    // 只有 light 一格别名时，dark 回退到 light 那一格的字面值——也就是同一别名，
    // 再按 dark 解析目标（所以拿到目标是深色列的值，而不是浅色列的）
    doc.tokens["color/only"] = { type: "color", values: { light: { alias: "color/ink" } } };
    expect(resolvePaint(doc, { token: "color/only" }, "dark")).toBe("#eeeeee");
  });

  it("成环与超深都按断链处理", () => {
    const doc = createDocWithPage();
    doc.tokens["color/a"] = { type: "color", values: { light: { alias: "color/b" } } };
    doc.tokens["color/b"] = { type: "color", values: { light: { alias: "color/a" } } };
    const cycle = resolveTokenValue(doc, "color/a");
    expect(cycle.kind).toBe("cycle");
    expect(resolvePaint(doc, { token: "color/a" })).toBe("#ff00ff");

    doc.tokens["color/self"] = { type: "color", values: { light: { alias: "color/self" } } };
    expect(resolveTokenValue(doc, "color/self").kind).toBe("cycle");

    // 精确边界（不成环）：MAX 条别名能解析，MAX + 1 条判环
    const buildChain = (aliases: number): string => {
      for (let i = 0; i <= aliases; i += 1) {
        doc.tokens[`color/n${i}`] = {
          type: "color",
          values: { light: i < aliases ? { alias: `color/n${i + 1}` } : "#222222" },
        };
      }
      return "color/n0";
    };
    expect(resolveTokenValue(doc, buildChain(MAX_TOKEN_ALIAS_DEPTH)).kind).toBe("value");
    expect(resolveTokenValue(doc, buildChain(MAX_TOKEN_ALIAS_DEPTH + 1)).kind).toBe("cycle");
  });

  it("checkTokenAlias 与 resolveTokenValue 的深度口径一致", () => {
    const doc = createDocWithPage();
    /** 造 c0 → … → c{aliasCount}（最后一个是字面量），链接数 = aliasCount */
    const build = (aliasCount: number): void => {
      for (let i = 0; i <= aliasCount; i += 1) {
        doc.tokens[`color/c${i}`] = {
          type: "color",
          values: { light: i < aliasCount ? { alias: `color/c${i + 1}` } : "#111111" },
        };
      }
    };

    // 恰好 MAX 条链接（next → c0 → … → c{MAX-1} → 字面量）：写侧放行、读侧能解析
    build(MAX_TOKEN_ALIAS_DEPTH - 1);
    expect(checkTokenAlias(doc, "color/next", "color/c0", "color")).toBeNull();
    doc.tokens["color/next"] = { type: "color", values: { light: { alias: "color/c0" } } };
    expect(resolveTokenValue(doc, "color/next").kind).toBe("value");

    // 再多一条（MAX + 1）：两侧都判环，不能出现"写入接受、渲染洋红"
    build(MAX_TOKEN_ALIAS_DEPTH);
    expect(checkTokenAlias(doc, "color/next2", "color/c0", "color")).toBe("cycle");
    doc.tokens["color/next2"] = { type: "color", values: { light: { alias: "color/c0" } } };
    expect(resolveTokenValue(doc, "color/next2").kind).toBe("cycle");
  });

  it("别名目标不存在时给出链路", () => {
    const doc = createDocWithPage();
    doc.tokens["color/a"] = { type: "color", values: { light: { alias: "color/b" } } };
    doc.tokens["color/b"] = { type: "color", values: { light: { alias: "color/gone" } } };
    const resolved = resolveTokenValue(doc, "color/a");
    expect(resolved).toMatchObject({ kind: "missing", at: "color/gone" });
    expect(resolved.kind === "missing" ? resolved.chain : []).toEqual(["color/a", "color/b"]);
  });

  it("数值别名照样生效", () => {
    const doc = createDocWithPage();
    doc.tokens["size/base"] = { type: "number", values: { light: 16 } };
    doc.tokens["size/body"] = { type: "number", values: { light: { alias: "size/base" } } };
    expect(resolveNumberToken(doc, "size/body", 10)).toBe(16);
  });

  it("类型不匹配的别名不参与解析（返回 type）", () => {
    const doc = createDocWithPage();
    doc.tokens["size/body"] = { type: "number", values: { light: 16 } };
    doc.tokens["color/bad"] = { type: "color", values: { light: { alias: "size/body" } } };
    expect(resolveTokenValue(doc, "color/bad", "light", "color")).toMatchObject({
      kind: "type",
      expected: "color",
      found: "number",
    });
    expect(resolvePaint(doc, { token: "color/bad" })).toBe("#ff00ff");
  });

  it("tokenValueOf 对没有 values 的手改文件返回 undefined", () => {
    expect(tokenValueOf({ type: "color" } as unknown as TokenEntry)).toBeUndefined();
  });
});

describe("Token 主题：诊断", () => {
  it("引用别名成环的节点报 TOKEN_ALIAS_CYCLE", () => {
    const doc = createDocWithPage();
    const pageId = doc.rootIds[0];
    doc.tokens["color/a"] = { type: "color", values: { light: { alias: "color/b" } } };
    doc.tokens["color/b"] = { type: "color", values: { light: { alias: "color/a" } } };
    const rect = createNode("rect", { name: "R", style: { fill: { token: "color/a" } } });
    rect.parentId = pageId;
    doc.nodes[rect.id] = rect;
    doc.nodes[pageId].children.push(rect.id);

    const result = diagnose(doc, [pageId], { codes: ["TOKEN_ALIAS_CYCLE"] });
    expect(result.diagnostics.map((d) => d.code)).toEqual(["TOKEN_ALIAS_CYCLE"]);
    expect(result.diagnostics[0]?.message).toContain("color/a → color/b → color/a");
  });

  it("别名指向不存在的 Token 报 TOKEN_MISSING 并带链路", () => {
    const doc = createDocWithPage();
    const pageId = doc.rootIds[0];
    doc.tokens["color/a"] = { type: "color", values: { light: { alias: "color/gone" } } };
    const rect = createNode("rect", { name: "R", style: { fill: { token: "color/a" } } });
    rect.parentId = pageId;
    doc.nodes[rect.id] = rect;
    doc.nodes[pageId].children.push(rect.id);

    const result = diagnose(doc, [pageId], { codes: ["TOKEN_MISSING"] });
    expect(result.diagnostics.map((d) => d.code)).toEqual(["TOKEN_MISSING"]);
    expect(result.diagnostics[0]?.message).toContain("alias chain: color/a → color/gone");
  });
});

describe("Token 主题：命令层校验", () => {
  it("doc.setDefaultTheme 只接受 light / dark，坏值整次回滚", () => {
    const store = new DocStore(createDocWithPage());
    expect(() =>
      store.apply({ type: "doc.setDefaultTheme", params: { value: "sepia" as never } }),
    ).toThrow(/core\.doc\.invalidTheme/);
    expect(store.doc.defaultTheme).toBe("light");
    expect(store.canUndo).toBe(false);
  });

  it("数值 Token 带深色列被命令层拒绝，null 仍然可以", () => {
    const store = new DocStore(createDocWithPage());
    expect(() =>
      store.apply({
        type: "token.define",
        params: { path: "size/body", tokenType: "number", value: 16, darkValue: 14 },
      }),
    ).toThrow(/core\.token\.darkUnsupported/);
    expect(store.doc.tokens["size/body"]).toBeUndefined();

    // null = "没有深色列"，撤销路径会这样传，必须放行
    store.apply({
      type: "token.define",
      params: { path: "size/body", tokenType: "number", value: 16, darkValue: null },
    });
    expect(store.doc.tokens["size/body"]).toEqual({ type: "number", values: { light: 16 } });
  });
});
