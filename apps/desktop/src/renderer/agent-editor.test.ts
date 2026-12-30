// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { MentionSpan } from "./agent-mention";
import type { AgentFileAttachment } from "./agent-files";
import {
  chipLabel,
  chipTarget,
  findChipsByTarget,
  getEditorCaret,
  getEditorSelection,
  insertChipAtOffsets,
  insertPlainText,
  mergeSnapshotFiles,
  removeChipFromDom,
  renderEditorDom,
  serializeEditorDom,
  setEditorSelection,
} from "./agent-editor";

function makeRoot(text = "", spans: MentionSpan[] = []): HTMLDivElement {
  const root = document.createElement("div");
  root.className = "input-editor";
  root.contentEditable = "true";
  document.body.append(root);
  renderEditorDom(root, text, spans);
  return root;
}

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("contenteditable 输入框序列化与 chip 操作", () => {
  it("文本 + 原子 chip 渲染后能原样序列化回 draft 与 spans", () => {
    const spans: MentionSpan[] = [
      { id: "s1", start: 2, end: 11, target: { kind: "file", name: "notes.md" } },
      { id: "s2", start: 14, end: 22, target: { kind: "image", id: "img1", path: "docs/a.png" } },
    ];
    const root = makeRoot("看 @notes.md 和 @a.png 总结", spans);
    const chips = root.querySelectorAll<HTMLElement>(".mention-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.contentEditable).toBe("false");
    expect(chipLabel(chips[0]!)).toBe("@notes.md");
    expect(chipTarget(chips[0]!)).toEqual({ kind: "file", name: "notes.md" });
    expect(serializeEditorDom(root)).toEqual({
      text: "看 @notes.md 和 @a.png 总结",
      spans,
    });
  });

  it("序列化忽略 chip 的 × 按钮文字，并把孤立 BR 视为空输入", () => {
    const root = makeRoot("@a.md ", [
      { id: "s1", start: 0, end: 5, target: { kind: "file", name: "a.md" } },
    ]);
    expect(serializeEditorDom(root).text).toBe("@a.md ");
    const empty = document.createElement("div");
    empty.append(document.createElement("br"));
    expect(serializeEditorDom(empty)).toEqual({ text: "", spans: [] });
  });

  it("在纯文本偏移处插入 chip + 尾部空格、插入普通文本并保持选区偏移", () => {
    const root = makeRoot("前 后");
    setEditorSelection(root, 2, 2);
    const caret = insertChipAtOffsets(
      root,
      2,
      2,
      "@brief.pdf",
      "s1",
      { kind: "file", name: "brief.pdf" },
      true,
    );
    expect(caret).toBe(13);
    expect(serializeEditorDom(root)).toEqual({
      text: "前 @brief.pdf 后",
      spans: [{ id: "s1", start: 2, end: 12, target: { kind: "file", name: "brief.pdf" } }],
    });
    expect(getEditorCaret(root)).toBe(13);
    insertPlainText(root, "看 ");
    expect(serializeEditorDom(root).text).toBe("前 @brief.pdf 看 后");
    expect(getEditorSelection(root)).toEqual({ start: 15, end: 15 });
  });

  it("删除 chip（含尾部空格）与按目标查找", () => {
    const target = { kind: "file" as const, name: "a.md" };
    const root = makeRoot("@a.md 文字", [{ id: "s1", start: 0, end: 5, target }]);
    const chips = findChipsByTarget(root, target);
    expect(chips).toHaveLength(1);
    const offset = removeChipFromDom(chips[0]!, true);
    expect(offset).toBe(0);
    expect(serializeEditorDom(root)).toEqual({ text: "文字", spans: [] });
  });
});


function attachment(overrides: Partial<AgentFileAttachment> = {}): AgentFileAttachment {
  return {
    id: "file_1",
    name: "notes.md",
    size: 1,
    content: "x",
    kind: "text",
    status: "ready",
    injected: false,
    ...overrides,
  };
}

describe("DOM 块元素与偏移 / 快速快照合并", () => {
  it("DIV/P 块边界隐式换行同时计入序列化与选区偏移", () => {
    const root = document.createElement("div");
    root.className = "input-editor";
    const first = document.createElement("div");
    first.textContent = "a";
    const second = document.createElement("div");
    second.textContent = "b";
    root.append(first, second);
    document.body.append(root);

    expect(serializeEditorDom(root)).toEqual({ text: "a\nb", spans: [] });

    const range = document.createRange();
    range.setStart(second.firstChild!, 0);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(getEditorSelection(root)).toEqual({ start: 2, end: 2 });

    // 第二个 div 内部起点在块边界换行之后
    range.setStart(second, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(getEditorSelection(root)).toEqual({ start: 2, end: 2 });

    // 根节点在第一个 div 之后、块边界换行之前
    range.setStart(root, 1);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(getEditorSelection(root)).toEqual({ start: 1, end: 1 });

    setEditorSelection(root, 2);
    expect(getEditorSelection(root)).toEqual({ start: 2, end: 2 });

    insertChipAtOffsets(root, 2, 2, "@x.md", "s1", { kind: "file", name: "x.md" }, true);
    expect(serializeEditorDom(root)).toEqual({
      text: "a\n@x.md b",
      spans: [{ id: "s1", start: 2, end: 7, target: { kind: "file", name: "x.md" } }],
    });
    expect(getEditorSelection(root)).toEqual({ start: 8, end: 8 });
  });

  it("P 块与 chip 组合的偏移也保持一致", () => {
    const root = document.createElement("div");
    root.className = "input-editor";
    const before = document.createElement("div");
    before.textContent = "@a.md ";
    root.append(before);
    const chips = root.querySelectorAll<HTMLElement>(".mention-chip");
    expect(chips).toHaveLength(0);
    document.body.append(root);

    renderEditorDom(root, "@a.md ", [{ id: "s1", start: 0, end: 5, target: { kind: "file", name: "a.md" } }]);
    const paragraph = document.createElement("p");
    paragraph.textContent = "尾巴";
    root.append(paragraph);
    expect(serializeEditorDom(root).text).toBe("@a.md \n尾巴");
    setEditorSelection(root, 7);
    expect(getEditorSelection(root)).toEqual({ start: 7, end: 7 });
  });

  it("快照合并：优先实时状态，丢弃既不在实时列表也不在活动解析里的 parsing 占位", () => {
    const parsing = attachment({ id: "p1", name: "p.pdf", kind: "pdf", status: "parsing" });
    const liveReady = attachment({ id: "r1", name: "r.md", content: "新内容" });
    const missingReady = attachment({ id: "m1", name: "old.md", content: "旧内容" });
    const snapshotReady = attachment({ id: "r1", name: "r.md", content: "旧内容" });

    expect(
      mergeSnapshotFiles([parsing, snapshotReady, missingReady], [liveReady], new Set()),
    ).toEqual([liveReady, missingReady]);
    expect(mergeSnapshotFiles([parsing], [], new Set(["p1"]))).toEqual([{ ...parsing }]);
  });
});
