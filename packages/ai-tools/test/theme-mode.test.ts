import { describe, expect, it } from "vitest";
import { call, setup } from "./helpers";

/** 主题覆盖（ADR-0042）：只有页面与画板能带，创建与更新两条路径都要支持。 */
describe("AI 工具：themeMode", () => {
  it("create_node 建画板时可以直接带 themeMode", async () => {
    const { store, run, pageId } = setup();
    const created = await call(run, "create_node", { kind: "frame", parentId: pageId, themeMode: "dark" });
    expect(store.doc.nodes[created.nodeId as string].themeMode).toBe("dark");
  });

  it("create_nodes 的每个节点各自校验", async () => {
    const { store, run, pageId } = setup();
    await run("create_nodes", {
      parentId: pageId,
      nodes: [
        { id: "n_dark", kind: "frame", themeMode: "dark" },
        { id: "n_inherit", kind: "frame" },
      ],
    });
    expect(store.doc.nodes["n_dark"].themeMode).toBe("dark");
    expect(store.doc.nodes["n_inherit"].themeMode).toBeUndefined();
  });

  it("update_node 可以设成 light / dark，传 null 回到继承", async () => {
    const { store, run, pageId } = setup();
    const frame = await call(run, "create_node", { kind: "frame", parentId: pageId });
    await run("update_node", { nodeId: frame.nodeId, themeMode: "dark" });
    expect(store.doc.nodes[frame.nodeId as string].themeMode).toBe("dark");
    await run("update_node", { nodeId: frame.nodeId, themeMode: null });
    expect(store.doc.nodes[frame.nodeId as string].themeMode).toBeUndefined();
  });

  it("其它节点类型带 themeMode 被拒（创建与更新都一样）", async () => {
    const { run, pageId } = setup();
    await expect(run("create_node", { kind: "rect", parentId: pageId, themeMode: "dark" })).rejects.toThrow(
      /page|frame/,
    );
    const rect = await call(run, "create_node", { kind: "rect", parentId: pageId });
    await expect(run("update_node", { nodeId: rect.nodeId, themeMode: "dark" })).rejects.toThrow(/page|frame/);
  });

  it("非法取值被拒", async () => {
    const { run, pageId } = setup();
    await expect(run("create_node", { kind: "frame", parentId: pageId, themeMode: "sepia" })).rejects.toThrow();
  });
});
