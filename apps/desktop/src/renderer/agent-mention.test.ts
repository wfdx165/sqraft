import { describe, expect, it } from "vitest";
import type { AiWorkspaceAttachmentFile } from "../shared/ipc";
import {
  detectTypedMention,
  filterMentionFiles,
  insertMentionReference,
  mentionArrowTarget,
  mentionDeleteRange,
  mentionKindBadge,
  mentionSegments,
  mentionSpanAt,
  mentionTargetsEqual,
  mentionUnitRange,
  moveMentionActive,
  mentionedWorkspacePaths,
  normalizeMentionSelection,
  refreshMentionToken,
  removeMentionTokens,
  snapMentionCaret,
  splitMentionPath,
  updateMentionSpans,
  type MentionSpan,
} from "./agent-mention";

const files: AiWorkspaceAttachmentFile[] = [
  { path: "brief.pdf", kind: "pdf", size: 100 },
  { path: "docs/Ref.png", kind: "image", size: 200 },
  { path: "docs/notes.md", kind: "text", size: 10 },
  { path: "my brief.pdf", kind: "pdf", size: 50 },
];

function fileSpan(start: number, end: number, name = "notes.md", id = "s1"): MentionSpan {
  return { id, start, end, target: { kind: "file", name } };
}

function imageSpan(start: number, end: number, id: string, path = "docs/Ref.png"): MentionSpan {
  return { id, start, end, target: { kind: "image", id: `img-${id}`, path } };
}

describe("输入坞 @ 触发与筛选逻辑", () => {
  it("只在行首或空白 / 换行后键入 @ 时触发（邮箱、单词内不触发）", () => {
    expect(detectTypedMention("", "@", 1)).toEqual({ start: 0, caret: 1, query: "" });
    expect(detectTypedMention("看看 ", "看看 @", 4)).toEqual({ start: 3, caret: 4, query: "" });
    expect(detectTypedMention("第一行\n", "第一行\n@", 5)).toEqual({ start: 4, caret: 5, query: "" });
    expect(detectTypedMention("a@", "a@b", 3)).toBeNull();
    expect(detectTypedMention("foo", "foo@", 4)).toBeNull();
    expect(detectTypedMention("参考", "参考@", 3)).toBeNull();
    // 粘贴多字符 / 粘贴包含 @ 的文本不触发
    expect(detectTypedMention("", "@brief", 6)).toBeNull();
    expect(detectTypedMention("", "hi @", 4)).toBeNull();
    // 替换选中文本为 @ 触发
    expect(detectTypedMention("hello world", "@ world", 1)).toEqual({ start: 0, caret: 1, query: "" });
  });

  it("浮层打开期间在 token 内更新筛选词，遇到空白 / 换行 / 删除 @ 即失效", () => {
    expect(refreshMentionToken("@br", 3, 0)).toEqual({ start: 0, caret: 3, query: "br" });
    expect(refreshMentionToken("前 @ref", 6, 2)).toEqual({ start: 2, caret: 6, query: "ref" });
    expect(refreshMentionToken("前 @ref 后", 7, 2)).toBeNull();
    expect(refreshMentionToken("前 @ref\n", 7, 2)).toBeNull();
    expect(refreshMentionToken("前 ref", 6, 2)).toBeNull();
    expect(refreshMentionToken("前 @", 2, 2)).toBeNull();
    expect(refreshMentionToken("@ref", 5, 0)).toBeNull();
    expect(refreshMentionToken("@中文", 3, 0)).toEqual({ start: 0, caret: 3, query: "中文" });
  });

  it("按相对路径不区分大小写过滤", () => {
    expect(filterMentionFiles(files, "").map((file) => file.path)).toEqual(files.map((file) => file.path));
    expect(filterMentionFiles(files, "REF").map((file) => file.path)).toEqual(["docs/Ref.png"]);
    expect(filterMentionFiles(files, "BRIEF").map((file) => file.path)).toEqual(["brief.pdf", "my brief.pdf"]);
    expect(filterMentionFiles(files, "docs/").map((file) => file.path)).toEqual(["docs/Ref.png", "docs/notes.md"]);
    expect(filterMentionFiles(files, "notes").map((file) => file.path)).toEqual(["docs/notes.md"]);
    expect(filterMentionFiles(files, "zzz")).toEqual([]);
  });

  it("候选过滤排除已引用的相对路径，图片也按来源路径去重", () => {
    const spans: MentionSpan[] = [fileSpan(0, 9, "docs/notes.md", "s1"), imageSpan(10, 18, "s2")];
    const paths = mentionedWorkspacePaths(spans);
    expect(paths).toEqual(new Set(["docs/notes.md", "docs/Ref.png"]));
    expect(filterMentionFiles(files, "", paths).map((file) => file.path)).toEqual([
      "brief.pdf",
      "my brief.pdf",
    ]);
    expect(filterMentionFiles(files, "docs", paths)).toEqual([]);
    // 去重按完整相对路径，不会把同名不同目录文件误判为重复
    expect(filterMentionFiles(files, "", new Set(["notes.md"])).map((file) => file.path)).toEqual(
      files.map((file) => file.path),
    );
  });

  it("候选项拆分文件名与所在目录", () => {
    expect(splitMentionPath("brief.pdf")).toEqual({ name: "brief.pdf", dir: "" });
    expect(splitMentionPath("docs/brief.pdf")).toEqual({ name: "brief.pdf", dir: "docs" });
    expect(splitMentionPath("a/b/my brief.pdf")).toEqual({ name: "my brief.pdf", dir: "a/b" });
  });

  it("选中后替换 @query 为 @文件名 并补空格，保留前后文字与正确光标", () => {
    const token = { start: 3, caret: 6, query: "br" };
    const result = insertMentionReference("请看 @br 的内容", token, "brief.pdf");
    expect(result.value).toBe("请看 @brief.pdf  的内容");
    expect(result.caret).toBe("请看 @brief.pdf ".length);
    const end = insertMentionReference("ab @", { start: 3, caret: 4, query: "" }, "notes.md");
    expect(end.value).toBe("ab @notes.md ");
    expect(end.caret).toBe(end.value.length);
  });

  it("按显式编辑区间平移 / 丢弃 @文件名 token，并报告被丢弃的 span（id 保持不变）", () => {
    const target = { kind: "file" as const, name: "notes.md" };
    const text = "@notes.md 请总结";
    const spans = [fileSpan(0, 9, "notes.md", "s1")];
    expect(updateMentionSpans(text, "开头 @notes.md 请总结", spans, { start: 0, end: 0 })).toEqual({
      spans: [fileSpan(3, 12, "notes.md", "s1")],
      dropped: [],
    });
    expect(updateMentionSpans(text, "@notes.md 请总结一下", spans, { start: text.length, end: text.length })).toEqual({
      spans,
      dropped: [],
    });
    // 在 token 内改字 / 删除：span 丢弃并回报
    expect(updateMentionSpans(text, "@notes 请总结", spans, { start: 6, end: 9 })).toEqual({
      spans: [],
      dropped: [{ id: "s1", start: 0, end: 9, target }],
    });
    expect(updateMentionSpans(text, "@xnotes.md 请总结", spans, { start: 1, end: 1 })).toEqual({
      spans: [],
      dropped: [{ id: "s1", start: 0, end: 9, target }],
    });
    // 在文件名与尾部空格之间插入也丢弃，避免产生半个 token
    expect(updateMentionSpans(text, "@notes.mdX 请总结", spans, { start: 9, end: 9 })).toEqual({
      spans: [],
      dropped: [{ id: "s1", start: 0, end: 9, target }],
    });
    // 替换区间覆盖 token 也丢弃
    expect(updateMentionSpans(text, "替换全部", spans, { start: 0, end: 6 })).toEqual({
      spans: [],
      dropped: [{ id: "s1", start: 0, end: 9, target }],
    });
    // 带空格的 token 也整体保留并平移
    const spaced = "@my brief.pdf 改一下";
    const spacedSpan = [fileSpan(0, 13, "my brief.pdf", "s1")];
    expect(updateMentionSpans(spaced, "请 @my brief.pdf 改一下", spacedSpan, { start: 0, end: 0 })).toEqual({
      spans: [fileSpan(2, 15, "my brief.pdf", "s1")],
      dropped: [],
    });
  });

  it("多个 token：按编辑区间保留正确目标，删掉第一个或第二个都不串目标", () => {
    const text = "@a.md @b.md ";
    const spans = [fileSpan(0, 5, "a.md", "a"), fileSpan(6, 11, "b.md", "b")];
    // 删第一个（含尾部空格）：只丢弃 a.md，b.md 平移到行首
    expect(updateMentionSpans(text, "@b.md ", spans, { start: 0, end: 6 })).toEqual({
      spans: [fileSpan(0, 5, "b.md", "b")],
      dropped: [spans[0]],
    });
    // 删第二个（含尾部空格）：只丢弃 b.md，a.md 位置不变
    expect(updateMentionSpans(text, "@a.md ", spans, { start: 6, end: 12 })).toEqual({
      spans: [fileSpan(0, 5, "a.md", "a")],
      dropped: [spans[1]],
    });
    // 在中间插入普通文字：两个 token 一起平移
    expect(updateMentionSpans(text, "@a.md 插入 @b.md ", spans, { start: 6, end: 6 })).toEqual({
      spans: [fileSpan(0, 5, "a.md", "a"), fileSpan(9, 14, "b.md", "b")],
      dropped: [],
    });
  });

  it("同名不同目录（token 文本相同）删除任意一个都保留原目标，不误删另一个附件", () => {
    const text = "@notes.md @notes.md ";
    const spans = [
      fileSpan(0, 9, "a/notes.md", "a"),
      fileSpan(10, 19, "b/notes.md", "b"),
    ];
    // 删第二个：第一个（a/notes.md）必须保留原 id 与目标
    expect(updateMentionSpans(text, "@notes.md ", spans, { start: 10, end: 20 })).toEqual({
      spans: [fileSpan(0, 9, "a/notes.md", "a")],
      dropped: [spans[1]],
    });
    // 删第一个：第二个（b/notes.md）保留原 id 与目标，平移到行首
    expect(updateMentionSpans(text, "@notes.md ", spans, { start: 0, end: 10 })).toEqual({
      spans: [fileSpan(0, 9, "b/notes.md", "b")],
      dropped: [spans[0]],
    });
    // 在两者之后删普通文字：两个 span 都不动
    const withTail = "@notes.md @notes.md tail";
    const tailSpans = [
      fileSpan(0, 9, "a/notes.md", "a"),
      fileSpan(10, 19, "b/notes.md", "b"),
    ];
    expect(updateMentionSpans(withTail, "@notes.md @notes.md t", tailSpans, { start: 21, end: 24 })).toEqual({
      spans: tailSpans,
      dropped: [],
    });
  });

  it("切分普通段与高亮 token 段", () => {
    const text = "看 @notes.md 和 @brief.pdf 总结";
    expect(
      mentionSegments(text, [
        fileSpan(2, 11, "notes.md", "n"),
        fileSpan(14, 24, "brief.pdf", "b"),
      ]),
    ).toEqual([
      { text: "看 ", mention: false },
      { text: "@notes.md", mention: true, tightLeft: false, tightRight: false },
      { text: " 和 ", mention: false },
      { text: "@brief.pdf", mention: true, tightLeft: false, tightRight: false },
      { text: " 总结", mention: false },
    ]);
    expect(mentionSegments("", [])).toEqual([]);
    expect(mentionSegments("普通文字", [])).toEqual([{ text: "普通文字", mention: false }]);
    // 越界 / 不再是 @ 边界的 span 被忽略
    expect(mentionSegments("普通文字", [fileSpan(0, 2)])).toEqual([{ text: "普通文字", mention: false }]);
    // 两个 token 只隔一个空格：面向对方的一侧标记紧邻
    expect(
      mentionSegments("@a.md @b.md ", [fileSpan(0, 5, "a.md", "a"), fileSpan(6, 11, "b.md", "b")]),
    ).toEqual([
      { text: "@a.md", mention: true, tightLeft: false, tightRight: true },
      { text: " ", mention: false },
      { text: "@b.md", mention: true, tightLeft: true, tightRight: false },
      { text: " ", mention: false },
    ]);
    // token 后紧跟普通文字：右侧紧邻；换行分隔的两 token 不算紧邻
    expect(mentionSegments("@a.md然后", [fileSpan(0, 5, "a.md", "a")])).toEqual([
      { text: "@a.md", mention: true, tightLeft: false, tightRight: true },
      { text: "然后", mention: false },
    ]);
    expect(mentionSegments("@a.md\n@b.md", [fileSpan(0, 5, "a.md", "a"), fileSpan(6, 11, "b.md", "b")])).toEqual([
      { text: "@a.md", mention: true, tightLeft: false, tightRight: false },
      { text: "\n", mention: false },
      { text: "@b.md", mention: true, tightLeft: false, tightRight: false },
    ]);
  });

  it("Backspace / Delete 整段删除 @文件名 token（含尾部空格）", () => {
    const text = "看 @notes.md 结";
    const spans = [fileSpan(2, 11)];
    const expected = { start: 2, end: 12, caret: 2 };
    // Backspace：token 尾部空格后 / 文件名末尾
    expect(mentionDeleteRange(text, spans, 12, "Backspace")).toEqual(expected);
    expect(mentionDeleteRange(text, spans, 11, "Backspace")).toEqual(expected);
    // Delete：token 起点 / 文件名与空格之间
    expect(mentionDeleteRange(text, spans, 2, "Delete")).toEqual(expected);
    expect(mentionDeleteRange(text, spans, 11, "Delete")).toEqual(expected);
    // 不紧贴 token 的普通删除不受影响
    expect(mentionDeleteRange(text, spans, 1, "Backspace")).toBeNull();
    expect(mentionDeleteRange(text, spans, 12, "Delete")).toBeNull();
    expect(mentionDeleteRange(text, spans, 13, "Backspace")).toBeNull();
    // 没有尾部空格时只删到 token 末尾
    expect(mentionDeleteRange("@a.md", [fileSpan(0, 5, "a.md")], 5, "Backspace")).toEqual({
      start: 0,
      end: 5,
      caret: 0,
    });
  });

  it("双击 / 光标定位识别 token 范围（含尾部空格）", () => {
    const text = "看 @notes.md 结";
    const spans = [fileSpan(2, 11)];
    expect(mentionSpanAt(text, spans, 2)).toEqual(spans[0]);
    expect(mentionSpanAt(text, spans, 11)).toEqual(spans[0]);
    expect(mentionSpanAt(text, spans, 12)).toEqual(spans[0]);
    expect(mentionSpanAt(text, spans, 13)).toBeNull();
    expect(mentionSpanAt(text, spans, 1)).toBeNull();
    expect(mentionUnitRange(text, spans[0]!)).toEqual({ start: 2, end: 12 });
  });

  it("光标吸附：原子单位内部按最近边界归位，文件名与尾部空格之间不会停住", () => {
    const text = "看 @notes.md 结";
    const spans = [fileSpan(2, 11)];
    expect(snapMentionCaret(text, spans, 4)).toBe(2);
    expect(snapMentionCaret(text, spans, 6)).toBe(2);
    expect(snapMentionCaret(text, spans, 9)).toBe(12);
    expect(snapMentionCaret(text, spans, 10)).toBe(12);
    // 偏移 11 在文件名 d 与尾部空格之间：吸附到空格后（12）
    expect(snapMentionCaret(text, spans, 11)).toBe(12);
    expect(snapMentionCaret(text, spans, 2)).toBe(2);
    expect(snapMentionCaret(text, spans, 12)).toBe(12);
    expect(snapMentionCaret(text, spans, 0)).toBe(0);
    expect(snapMentionCaret(text, spans, 6, "end")).toBe(12);
    expect(snapMentionCaret(text, spans, 10, "start")).toBe(2);
    // 无尾部空格（文本末尾）时 end 是合法落点
    expect(snapMentionCaret("@notes.md", [fileSpan(0, 9)], 9)).toBe(9);
  });

  it("选区端点归一：折叠吸附，非折叠选区只要碰到原子单位内部就扩成完整单位", () => {
    const text = "看 @notes.md 结";
    const spans = [fileSpan(2, 11)];
    expect(normalizeMentionSelection(text, spans, 5, 5)).toEqual({ start: 2, end: 2 });
    expect(normalizeMentionSelection(text, spans, 9, 9)).toEqual({ start: 12, end: 12 });
    expect(normalizeMentionSelection(text, spans, 11, 11)).toEqual({ start: 12, end: 12 });
    // 起点在 token 内、终点在之后：向前扩到 token 起点
    expect(normalizeMentionSelection(text, spans, 5, 13)).toEqual({ start: 2, end: 13 });
    // 终点在 token 内、起点在之前：向后扩到完整单位末尾（含尾部空格）
    expect(normalizeMentionSelection(text, spans, 0, 9)).toEqual({ start: 0, end: 12 });
    // 终点恰在文件名与尾部空格之间：也扩到完整单位
    expect(normalizeMentionSelection(text, spans, 0, 11)).toEqual({ start: 0, end: 12 });
    // 只选中尾部空格：向前扩成完整单位
    expect(normalizeMentionSelection(text, spans, 11, 12)).toEqual({ start: 2, end: 12 });
    // 两端都在同一 token 内：选中整个单位
    expect(normalizeMentionSelection(text, spans, 5, 9)).toEqual({ start: 2, end: 12 });
    // 不碰 token 的选区保持原样
    expect(normalizeMentionSelection(text, spans, 0, 1)).toEqual({ start: 0, end: 1 });
    expect(normalizeMentionSelection(text, spans, 12, 13)).toEqual({ start: 12, end: 13 });
  });

  it("方向键跨 token 跳到另一端（右端含尾部空格），不在 token 内部停留", () => {
    const text = "看 @notes.md 结";
    const spans = [fileSpan(2, 11)];
    expect(mentionArrowTarget(text, spans, 12, -1)).toBe(2);
    expect(mentionArrowTarget(text, spans, 11, -1)).toBe(2);
    expect(mentionArrowTarget(text, spans, 5, -1)).toBe(2);
    expect(mentionArrowTarget(text, spans, 2, -1)).toBeNull();
    expect(mentionArrowTarget(text, spans, 2, 1)).toBe(12);
    expect(mentionArrowTarget(text, spans, 5, 1)).toBe(12);
    expect(mentionArrowTarget(text, spans, 11, 1)).toBe(12);
    expect(mentionArrowTarget(text, spans, 12, 1)).toBeNull();
    expect(mentionArrowTarget(text, spans, 13, -1)).toBeNull();
  });

  it("按目标或 id 移除 token（连同尾部空格）并平移其余 span（id 保留）", () => {
    const text = "看 @a.md 和 @b.md 总结";
    const spans = [fileSpan(2, 7, "a.md", "a"), fileSpan(10, 15, "b.md", "b")];
    const removedA = removeMentionTokens(text, spans, (span) =>
      mentionTargetsEqual(span.target, { kind: "file", name: "a.md" }),
    );
    expect(removedA.value).toBe("看 和 @b.md 总结");
    expect(removedA.spans).toEqual([fileSpan(4, 9, "b.md", "b")]);
    expect(removedA.removed).toEqual([spans[0]]);

    const removedB = removeMentionTokens(removedA.value, removedA.spans, (span) =>
      mentionTargetsEqual(span.target, { kind: "file", name: "b.md" }),
    );
    expect(removedB.value).toBe("看 和 总结");
    expect(removedB.spans).toEqual([]);
    expect(removedB.removed).toEqual([fileSpan(4, 9, "b.md", "b")]);

    // 同一文件多次引用：一次删除全部命中的 token
    const twice = "@a.md @a.md x";
    const multi = removeMentionTokens(
      twice,
      [fileSpan(0, 5, "a.md", "a1"), fileSpan(6, 11, "a.md", "a2")],
      (span) => mentionTargetsEqual(span.target, { kind: "file", name: "a.md" }),
    );
    expect(multi.value).toBe("x");
    expect(multi.spans).toEqual([]);
    expect(multi.removed).toHaveLength(2);

    // 同名不同目标：按 id 只删其中一个
    const sameText = "@notes.md @notes.md ";
    const byIdSpans = [
      fileSpan(0, 9, "a/notes.md", "a"),
      fileSpan(10, 19, "b/notes.md", "b"),
    ];
    const onlyB = removeMentionTokens(sameText, byIdSpans, (span) => span.id === "b");
    expect(onlyB.value).toBe("@notes.md ");
    expect(onlyB.spans).toEqual([fileSpan(0, 9, "a/notes.md", "a")]);
    expect(onlyB.removed).toEqual([byIdSpans[1]]);

    // 未命中时原样返回
    const none = removeMentionTokens(text, spans, (span) =>
      mentionTargetsEqual(span.target, { kind: "file", name: "c.md" }),
    );
    expect(none).toMatchObject({ value: text, removed: [] });
    expect(none.spans).toHaveLength(2);
  });

  it("高亮循环移动与类型徽标", () => {
    expect(moveMentionActive(0, 1, 3)).toBe(1);
    expect(moveMentionActive(2, 1, 3)).toBe(0);
    expect(moveMentionActive(0, -1, 3)).toBe(2);
    expect(moveMentionActive(0, 1, 0)).toBe(0);
    expect(mentionKindBadge("image")).toBe("IMG");
    expect(mentionKindBadge("text")).toBe("TXT");
    expect(mentionKindBadge("pdf")).toBe("PDF");
    expect(mentionKindBadge("docx")).toBe("DOC");
    expect(mentionKindBadge("pptx")).toBe("PPT");
  });
});
