import { describe, expect, it } from "vitest";
import { selectedAgentNode } from "./agent-node-context";

const nodes = {
  a: { id: "a", name: "卡片", type: "rectangle" },
  b: { id: "b", name: "按钮", type: "rectangle" },
};

describe("选中节点上下文", () => {
  it("空选区返回 null，单节点返回快照", () => {
    expect(selectedAgentNode(nodes, [])).toBeNull();
    expect(selectedAgentNode(nodes, ["a"])).toEqual({ id: "a", name: "卡片", type: "rectangle" });
  });

  it("多选静默取最后选中节点", () => {
    expect(selectedAgentNode(nodes, ["a", "b"])).toEqual({
      id: "b",
      name: "按钮",
      type: "rectangle",
    });
  });

  it("选中节点已被删除时返回 null", () => {
    expect(selectedAgentNode(nodes, ["a", "missing"])).toBeNull();
  });
});
