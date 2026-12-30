// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { ChipClipboardPayload } from "./agent-editor";
import {
  clearAgentClipboardSnapshot,
  clearAgentClipboardSnapshotForSession,
  getAgentEditorPasteHandler,
  matchAgentClipboardSnapshot,
  registerAgentEditorPasteHandler,
  rememberAgentClipboardSnapshot,
} from "./agent-editor-clipboard";

function payload(sessionId: string): ChipClipboardPayload {
  return {
    version: 1,
    sessionId,
    segments: [{ kind: "text", text: "@a.md " }],
  };
}

afterEach(() => {
  clearAgentClipboardSnapshot();
});

describe("Agent 应用内剪贴板快照", () => {
  it("同会话且剪贴板纯文本一致时命中", () => {
    const data = payload("s1");
    rememberAgentClipboardSnapshot("s1", data, "@a.md ");
    expect(matchAgentClipboardSnapshot("s1", "@a.md ")).toBe(data);
  });

  it("跨会话或外部剪贴板覆盖（纯文本变化）不命中", () => {
    rememberAgentClipboardSnapshot("s1", payload("s1"), "@a.md ");
    expect(matchAgentClipboardSnapshot("s2", "@a.md ")).toBeNull();
    expect(matchAgentClipboardSnapshot("s1", "外部复制的新文本")).toBeNull();
    expect(matchAgentClipboardSnapshot("s1", "")).toBeNull();
  });

  it("平台换行差异（CRLF / CR）仍按同一纯文本匹配", () => {
    const data = payload("s1");
    rememberAgentClipboardSnapshot("s1", data, "第一行\n@a.md ");
    expect(matchAgentClipboardSnapshot("s1", "第一行\r\n@a.md ")).toBe(data);
    expect(matchAgentClipboardSnapshot("s1", "第一行\r@a.md ")).toBe(data);
  });

  it("无快照或按会话清理后不命中", () => {
    expect(matchAgentClipboardSnapshot("s1", "@a.md ")).toBeNull();
    rememberAgentClipboardSnapshot("s1", payload("s1"), "@a.md ");
    clearAgentClipboardSnapshotForSession("s2");
    expect(matchAgentClipboardSnapshot("s1", "@a.md ")).not.toBeNull();
    clearAgentClipboardSnapshotForSession("s1");
    expect(matchAgentClipboardSnapshot("s1", "@a.md ")).toBeNull();
  });

  it("粘贴桥按编辑器元素绑定，注销只移除同一个 handler", () => {
    const editor = document.createElement("div");
    const handler = {
      sessionId: () => "s1",
      pastePayload: () => {},
      pasteText: () => {},
    };
    const replace = { ...handler };
    const off = registerAgentEditorPasteHandler(editor, handler);
    expect(getAgentEditorPasteHandler(editor)).toBe(handler);
    const offReplace = registerAgentEditorPasteHandler(editor, replace);
    off();
    expect(getAgentEditorPasteHandler(editor)).toBe(replace);
    offReplace();
    expect(getAgentEditorPasteHandler(editor)).toBeNull();
    expect(getAgentEditorPasteHandler(null)).toBeNull();
  });
});
