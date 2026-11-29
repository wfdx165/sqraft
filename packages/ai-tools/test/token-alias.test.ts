import { describe, expect, it } from "vitest";
import { call, setup } from "./helpers";

describe("Token 别名：写入校验", () => {
  it("同类型别名可以写入，get_tokens 原样返回 { alias }", async () => {
    const { store, run } = setup();
    await run("define_token", { path: "color/base", type: "color", value: "#3366ff" });
    await run("define_token", { path: "color/primary", type: "color", value: { alias: "color/base" } });
    expect(store.doc.tokens["color/primary"]).toEqual({
      type: "color",
      values: { light: { alias: "color/base" } },
    });
    const tokens = (await call(run, "get_tokens")) as { tokens: Record<string, unknown> };
    expect(tokens.tokens["color/primary"]).toEqual({ type: "color", value: { alias: "color/base" } });
  });

  it("目标不存在 / 类型不同 / 指向自己都被拒", async () => {
    const { run } = setup();
    await run("define_token", { path: "color/base", type: "color", value: "#3366ff" });
    await run("define_token", { path: "size/body", type: "number", value: 16 });
    await expect(
      run("define_token", { path: "color/a", type: "color", value: { alias: "color/gone" } }),
    ).rejects.toThrow(/不存在/);
    await expect(
      run("define_token", { path: "color/a", type: "color", value: { alias: "size/body" } }),
    ).rejects.toThrow(/同类型/);
    await expect(
      run("define_token", { path: "color/a", type: "color", value: { alias: "color/a" } }),
    ).rejects.toThrow(/自己/);
  });

  it("成环与超过 8 层都在写入时被拒", async () => {
    const { run } = setup();
    await run("define_token", { path: "color/a", type: "color", value: "#111111" });
    await run("define_token", { path: "color/b", type: "color", value: { alias: "color/a" } });
    await expect(
      run("define_token", { path: "color/a", type: "color", value: { alias: "color/b" } }),
    ).rejects.toThrow(/TOKEN_ALIAS_CYCLE/);

    // 链长恰好 8 条（c0 → c1 → … → c7 → c8 是字面量）可以写；
    // 再从 c0 接一条（9 条）就拒——与 resolveTokenValue 的读取口径同一格
    for (let i = 0; i <= 8; i += 1) {
      await run("define_token", { path: `color/c${i}`, type: "color", value: "#222222" });
    }
    for (let i = 7; i >= 0; i -= 1) {
      await run("define_token", { path: `color/c${i}`, type: "color", value: { alias: `color/c${i + 1}` } });
    }
    await throwIfNotRejected(run, "color/top", "color/c0");
  });

  async function throwIfNotRejected(
    run: Awaited<ReturnType<typeof setup>>["run"],
    from: string,
    to: string,
  ): Promise<void> {
    await expect(
      run("define_token", { path: from, type: "color", value: { alias: to } }),
    ).rejects.toThrow(/TOKEN_ALIAS_CYCLE/);
  }
});

describe("Token 别名：改名与删除", () => {
  it("rename_token 同一条命令里改写别名目标", async () => {
    const { store, run } = setup();
    await run("define_token", { path: "color/base", type: "color", value: "#3366ff" });
    await run("define_token", { path: "color/primary", type: "color", value: { alias: "color/base" } });
    await run("rename_token", { from: "color/base", to: "color/ink" });
    expect(store.doc.tokens["color/primary"].values.light).toEqual({ alias: "color/ink" });
    store.undo();
    expect(store.doc.tokens["color/primary"].values.light).toEqual({ alias: "color/base" });
  });

  it("仍被别名的 Token 不能删除，消息里列出引用者", async () => {
    const { run } = setup();
    await run("define_token", { path: "color/base", type: "color", value: "#3366ff" });
    await run("define_token", { path: "color/primary", type: "color", value: { alias: "color/base" } });
    await expect(run("delete_token", { path: "color/base", detach: true })).rejects.toThrow(/color\/primary/);
    // 先改掉别名就能删
    await run("define_token", { path: "color/primary", type: "color", value: "#3366ff" });
    await expect(run("delete_token", { path: "color/base", detach: true })).resolves.toBeTypeOf("string");
  });
});

describe("Token 别名：严格模式", () => {
  it("严格模式下 fill 引用别名算合法，字面量仍被拒", async () => {
    const { store, run, pageId } = setup();
    await run("define_token", { path: "color/base", type: "color", value: "#3366ff" });
    await run("define_token", { path: "color/primary", type: "color", value: { alias: "color/base" } });
    store.apply({ type: "doc.setStrictTokens", params: { value: true } });

    const res = await call(run, "create_node", { kind: "rect", parentId: pageId, fillToken: "color/primary" });
    expect(store.doc.nodes[res.nodeId as string].style.fill).toEqual({ token: "color/primary" });
    await expect(run("create_node", { kind: "rect", parentId: pageId, fill: "#3366ff" })).rejects.toThrow(
      /TOKEN_REQUIRED/,
    );
  });
});
