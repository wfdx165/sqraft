import { describe, expect, it } from "vitest";
import { MUTATING_TOOLS, tools } from "../src/index";
import { call, setup } from "./helpers";

async function makeRects(run: Awaited<ReturnType<typeof setup>>["run"], pageId: string, values: string[]) {
  for (const fill of values) {
    await run("create_node", { kind: "rect", parentId: pageId, fill });
  }
}

describe("audit_props：盘点", () => {
  it("按属性分组并给 count / sampleNodeIds / tokenRefs", async () => {
    const { run, pageId } = setup();
    await run("define_token", { path: "color/primary", type: "color", value: "#3366ff" });
    await makeRects(run, pageId, ["#3366FF", "#3366ff", "#111111"]);
    await run("create_node", { kind: "rect", parentId: pageId, fillToken: "color/primary" });

    const res = (await call(run, "audit_props", { props: ["fill"] })) as {
      props: { prop: string; total: number; groups: { value: string; count: number; tokenRefs: string[] }[] }[];
    };
    const fill = res.props[0];
    expect(fill.prop).toBe("fill");
    expect(fill.total).toBe(4);
    const literal = fill.groups.find((g) => g.value === "#3366ff" && g.tokenRefs.length === 0);
    expect(literal?.count).toBe(2);
    const bound = fill.groups.find((g) => g.tokenRefs.length > 0);
    expect(bound?.tokenRefs).toEqual(["color/primary"]);
    expect(fill.groups.find((g) => g.value === "#111111")?.count).toBe(1);
  });

  it("document scope 把组件母版算进来，page scope 不算", async () => {
    const { run, pageId } = setup();
    await makeRects(run, pageId, ["#111111"]);
    const component = await call(run, "create_node", { kind: "component", fill: "#222222" });
    await run("create_node", { kind: "rect", parentId: component.nodeId as string, fill: "#333333" });

    const all = (await call(run, "audit_props", { props: ["fill"] })) as { scope: { components: number; nodes: number } };
    expect(all.scope.components).toBe(1);
    const page = (await call(run, "audit_props", { scope: "page", pageId, props: ["fill"] })) as {
      props: { total: number }[];
    };
    // 页面里只有那个 #111111 的矩形（页面自身没有填充）
    expect(page.props[0].total).toBe(1);
  });

  it("groupNear 只对颜色给近似分组，关掉时没有 near", async () => {
    const { run, pageId } = setup();
    await makeRects(run, pageId, ["#3366ff", "#3366fe", "#ff0000"]);
    const near = (await call(run, "audit_props", { props: ["fill"], groupNear: true })) as {
      props: { near?: { members: string[]; total: number }[] }[];
    };
    expect(near.props[0].near?.length).toBe(1);
    expect(near.props[0].near?.[0].members).toHaveLength(2);
    const plain = (await call(run, "audit_props", { props: ["fill"] })) as { props: { near?: unknown }[] };
    expect(plain.props[0].near).toBeUndefined();
  });

  it("隐藏节点默认不盘点，includeHidden 才计入", async () => {
    const { store, run, pageId } = setup();
    await makeRects(run, pageId, ["#abcdef"]);
    const hidden = await call(run, "create_node", { kind: "rect", parentId: pageId, fill: "#abcdef" });
    store.apply({ type: "node.update", params: { nodeId: hidden.nodeId as string, patch: { visible: false } } });

    const res = (await call(run, "audit_props", { props: ["fill"] })) as { props: { total: number }[] };
    expect(res.props[0].total).toBe(1);

    const withHidden = (await call(run, "audit_props", { props: ["fill"], includeHidden: true })) as {
      scope: { nodes: number };
      props: { total: number; groups: { count: number }[] }[];
    };
    expect(withHidden.props[0].total).toBe(2);
    expect(withHidden.props[0].groups[0].count).toBe(2);
    expect(withHidden.scope.nodes).toBe(3); // 页面 + 两个矩形（页面自身没有填充）
  });
  it("逐角 / 逐边报解析后的值，绑定关系仍在 tokenRefs 里", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "radius/sm", type: "number", value: 4 });
    const made = await call(run, "create_node", { kind: "rect", parentId: pageId, fill: "#111111" });
    const id = made.nodeId as string;
    store.apply({
      type: "node.update",
      params: {
        nodeId: id,
        patch: {
          style: {
            ...store.doc.nodes[id].style,
            cornerRadius: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
            cornerRadiusTokens: { topLeft: "radius/sm" },
          },
        },
      },
    });

    const res = (await call(run, "audit_props", { props: ["cornerRadius"] })) as {
      props: { groups: { value: number; count: number; tokenRefs: string[] }[] }[];
    };
    const groups = res.props[0].groups;
    // 左上角渲染值是 4（Token 覆盖字面量 8），不是原始字面量
    expect(groups.find((g) => g.tokenRefs.includes("radius/sm"))).toMatchObject({ value: 4, count: 1 });
    expect(groups.find((g) => g.tokenRefs.length === 0)).toMatchObject({ value: 8, count: 3 });
  });
});

describe("replace_props：归一", () => {
  it("50 处散落色值 2 次调用归一，一次撤销全撤", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#111111" });
    await run("define_token", { path: "color/b", type: "color", value: "#222222" });
    await makeRects(run, pageId, [...Array(25).fill("#111111"), ...Array(25).fill("#222222")]);
    const revision = store.doc;

    await run("replace_props", {
      replacements: [
        { prop: "fill", from: "#111111", to: { token: "color/a" } },
        { prop: "fill", from: "#222222", to: { token: "color/b" } },
      ],
    });
    const fills = Object.values(store.doc.nodes).map((n) => n.style.fill).filter(Boolean);
    expect(fills.filter((fill) => fill && "token" in fill && fill.token === "color/a")).toHaveLength(25);
    expect(fills.filter((fill) => fill && "token" in fill && fill.token === "color/b")).toHaveLength(25);

    store.undo();
    expect(
      Object.values(store.doc.nodes).filter((n) => n.style.fill && "value" in (n.style.fill ?? {})),
    ).toHaveLength(50);
    expect(revision).toBeTruthy();
  });

  it("可能跳过的三类都在 skipped 里按原因计数，且和命中数对得上", async () => {
    const { run, pageId } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#111111" });
    await makeRects(run, pageId, ["#111111", "#111111"]);
    // 已绑 Token 的节点
    await run("create_node", { kind: "rect", parentId: pageId, fillToken: "color/a" });
    // 渐变填充
    await run("create_node", {
      kind: "rect",
      parentId: pageId,
      fillGradient: {
        type: "linear",
        from: { x: 0, y: 0.5 },
        to: { x: 1, y: 0.5 },
        stops: [
          { offset: 0, color: "#111111" },
          { offset: 1, color: "#222222" },
        ],
      },
    });

    const res = (await call(run, "replace_props", {
      replacements: [{ prop: "fill", from: "#111111", to: { token: "color/a" } }],
    })) as { changed: number; skipped: { reason: string; count: number }[] };
    expect(res.changed).toBe(2);
    const reasons = Object.fromEntries(res.skipped.map((s) => [s.reason, s.count]));
    expect(reasons.gradient).toBe(1);
    // 已绑 Token 的那个节点取值同样是 #111111，命中"token-bound"跳过
    expect(reasons["token-bound"]).toBe(1);
  });

  it("数值属性绑了 Token 不会被字面量替换悄悄解绑", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "size/body", type: "number", value: 16 });
    await run("define_token", { path: "size/lg", type: "number", value: 20 });
    const bound = await call(run, "create_node", {
      kind: "text",
      parentId: pageId,
      text: "绑了 Token",
      fontSizeToken: "size/body",
    });
    await run("create_node", { kind: "text", parentId: pageId, text: "字面量", fontSize: 16 });

    const res = (await call(run, "replace_props", {
      replacements: [{ prop: "fontSize", from: 16, to: 14 }],
    })) as { changed: number; skipped: { reason: string; prop: string; count: number }[] };
    expect(res.changed).toBe(1);
    expect(res.skipped).toContainEqual(
      expect.objectContaining({ reason: "token-bound", prop: "fontSize", count: 1 }),
    );
    // 绑着的那一个保持引用，没有被写成字面量
    const boundStyle = store.doc.nodes[bound.nodeId as string].style;
    expect(boundStyle.fontSizeToken).toBe("size/body");
    expect(boundStyle.fontSize).toBeUndefined();

    // 换成另一条 Token 仍然允许（from 就是那条 Token）
    const relink = (await call(run, "replace_props", {
      replacements: [{ prop: "fontSize", from: { token: "size/body" }, to: { token: "size/lg" } }],
    })) as { changed: number };
    expect(relink.changed).toBe(1);
    expect(store.doc.nodes[bound.nodeId as string].style.fontSizeToken).toBe("size/lg");
  });

  it("严格模式下 to 为字面量被拒、为 Token 放行", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#111111" });
    await makeRects(run, pageId, ["#999999"]);
    store.apply({ type: "doc.setStrictTokens", params: { value: true } });
    await expect(
      run("replace_props", { replacements: [{ prop: "fill", from: "#999999", to: "#111111" }] }),
    ).rejects.toThrow(/TOKEN_REQUIRED/);
    await expect(
      run("replace_props", { replacements: [{ prop: "fill", from: "#999999", to: { token: "color/a" } }] }),
    ).resolves.toBeTypeOf("string");
  });

  it("目标 Token 不存在时提示先 define_token", async () => {
    const { run, pageId } = setup();
    await makeRects(run, pageId, ["#999999"]);
    await expect(
      run("replace_props", { replacements: [{ prop: "fill", from: "#999999", to: { token: "color/gone" } }] }),
    ).rejects.toThrow(/define_token/);
  });

  it("逐角只改未绑定的项，已绑定的角保持引用", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "radius/sm", type: "number", value: 4 });
    const created = await call(run, "create_node", { kind: "rect", parentId: pageId, fill: "#888888" });
    const nodeId = created.nodeId as string;
    store.apply({
      type: "node.update",
      params: {
        nodeId,
        patch: {
          style: {
            ...store.doc.nodes[nodeId].style,
            cornerRadius: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 0 },
            cornerRadiusTokens: { topLeft: "radius/sm" },
          },
        },
      },
    });
    await run("replace_props", { replacements: [{ prop: "cornerRadius", from: 8, to: 12 }] });
    const style = store.doc.nodes[nodeId].style;
    // 左上角绑了 Token：字面量 8 原样保留（渲染时由 Token 覆盖），只改未绑定的三个角
    expect(style.cornerRadius).toMatchObject({ topLeft: 8, topRight: 12, bottomRight: 12, bottomLeft: 0 });
    expect(style.cornerRadiusTokens?.topLeft).toBe("radius/sm");
  });

  it("没有命中时返回 changed: 0，不报错", async () => {
    const { run, pageId } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#000000" });
    await makeRects(run, pageId, ["#123456"]);
    const res = (await call(run, "replace_props", {
      replacements: [{ prop: "fill", from: "#000000", to: { token: "color/a" } }],
    })) as { changed: number };
    expect(res.changed).toBe(0);
  });

  it("changed 报节点数、byProp 报命中次数：同一节点命中两条也只算一个", async () => {
    const { run, pageId } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#111111" });
    await run("create_node", { kind: "rect", parentId: pageId, fill: "#111111" });
    const res = (await call(run, "replace_props", {
      replacements: [
        { prop: "fill", from: "#111111", to: "#222222" },
        { prop: "fill", from: "#222222", to: { token: "color/a" } },
      ],
    })) as { changed: number; byProp: Record<string, number> };
    expect(res.changed).toBe(1);
    expect(res.byProp.fill).toBe(2);
  });

  it("分组数超上限时截断并置 truncated", async () => {
    const { run, pageId } = setup();
    // 55 个互不相同的色值 → 每个都是独立分组
    for (let i = 0; i < 55; i += 1) {
      await run("create_node", { kind: "rect", parentId: pageId, fill: `#${i.toString(16).padStart(6, "0")}` });
    }
    const res = (await call(run, "audit_props", { props: ["fill"] })) as {
      truncated: boolean;
      props: { groupCount: number; groups: unknown[] }[];
    };
    expect(res.truncated).toBe(true);
    expect(res.props[0].groupCount).toBeGreaterThan(50);
    expect(res.props[0].groups.length).toBe(50);
  });
});


describe("工具表", () => {
  // 工具总数只在这一处断言：每次加工具只改这里，别在各功能测试里各抄一份（合并时最容易撞）。
  it("audit_props 只读、replace_props 在 MUTATING_TOOLS 里，工具总数 44", () => {
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("audit_props");
    expect(names).toContain("replace_props");
    expect(names).toHaveLength(44);
    expect(MUTATING_TOOLS.has("replace_props")).toBe(true);
    expect(MUTATING_TOOLS.has("audit_props")).toBe(false);
  });
});
