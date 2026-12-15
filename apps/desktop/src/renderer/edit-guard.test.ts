import { beforeEach, describe, expect, it } from "vitest";
import { createDocWithPage, createNode, firstPageId } from "@sqraft/core";
import { accountUi } from "./account";
import { docStore, select, ui } from "./store";
import { toastUi } from "./toast";
import { nudgeSelection } from "./canvas/nudge";

describe("只读 / 锁定编辑闸门", () => {
  let pageId: string;
  let rectId: string;

  beforeEach(() => {
    accountUi.view.signedIn = true;
    accountUi.view.readOnly = false;
    accountUi.view.phase = "ok";
    docStore.replace(createDocWithPage());
    pageId = firstPageId(docStore.doc)!;
    const rect = createNode("rect", { parentId: pageId, x: 10, y: 20, width: 30, height: 40 });
    rectId = rect.id;
    docStore.apply({ type: "node.create", params: { nodes: [rect], parentId: pageId } });
    select([rectId]);
    ui.selection = [rectId];
  });

  it("正常登录态可以直接 apply / 微移", () => {
    nudgeSelection(5, 6);
    expect(docStore.doc.nodes[rectId]?.x).toBe(15);
    expect(docStore.doc.nodes[rectId]?.y).toBe(26);
  });

  it("只读时直接 docStore.apply 不修改文档，并提示只读", () => {
    accountUi.view.phase = "readOnly";
    accountUi.view.readOnly = true;
    const count = Object.keys(docStore.doc.nodes).length;
    docStore.apply({
      type: "node.create",
      params: { nodes: [createNode("rect", { parentId: pageId, x: 0, y: 0, width: 5, height: 5 })], parentId: pageId },
    });
    expect(Object.keys(docStore.doc.nodes).length).toBe(count);
    expect(toastUi.message).toContain("只读");
  });

  it("只读时方向键微移被拦截", () => {
    accountUi.view.phase = "readOnly";
    accountUi.view.readOnly = true;
    nudgeSelection(5, 6);
    expect(docStore.doc.nodes[rectId]?.x).toBe(10);
    expect(docStore.doc.nodes[rectId]?.y).toBe(20);
  });

  it("锁定时同样禁止写入（不能因为 readOnly 为 false 放行）", () => {
    accountUi.view.phase = "locked";
    accountUi.view.readOnly = false;
    const count = Object.keys(docStore.doc.nodes).length;
    docStore.apply({ type: "node.update", params: { nodeId: rectId, patch: { x: 999 } } });
    expect(docStore.doc.nodes[rectId]?.x).toBe(10);
    expect(Object.keys(docStore.doc.nodes).length).toBe(count);
  });

  it("只读时 transact 不执行回调", async () => {
    accountUi.view.phase = "readOnly";
    accountUi.view.readOnly = true;
    let ran = false;
    await docStore.transact("test", () => {
      ran = true;
    });
    expect(ran).toBe(false);
  });

  it("未登录时提示先登录", () => {
    accountUi.view.signedIn = false;
    docStore.apply({ type: "node.update", params: { nodeId: rectId, patch: { x: 777 } } });
    expect(docStore.doc.nodes[rectId]?.x).toBe(10);
    expect(toastUi.message).toContain("登录");
  });
});
