import { describe, expect, it } from "vitest";
import { ATTACHMENT_BLOCK_START, compactHistoryMessageContent, hasAttachmentBlock } from "./agent-history";

function block(files: Array<{ name: string; meta: string; body: string }>): string {
  return [
    ATTACHMENT_BLOCK_START,
    "The user attached the following files.",
    "",
    ...files.flatMap((file) => [
      `--- File: ${file.name} (${file.meta}) ---`,
      file.body,
      `--- End of file: ${file.name} ---`,
    ]),
  ].join("\n");
}

describe("历史附件区块压缩", () => {
  it("字符串消息保留用户正文，把附件正文替换为元数据与 read_file 提示", () => {
    const content = `请参考这两个文件\n\n${block([
      { name: "prd.pdf", meta: "pdf, 12 pages", body: "很长的 PRD 正文" },
      { name: "brief.docx", meta: "docx", body: "很长的 Word 正文" },
    ])}`;
    const result = compactHistoryMessageContent(content);
    expect(result.changed).toBe(true);
    expect(result.content).toContain("请参考这两个文件");
    expect(result.content).toContain(
      "[Earlier attachment content compacted: prd.pdf (pdf, 12 pages), brief.docx (docx). Use read_file with path \"@attached/<name>\" if the content is still needed.]",
    );
    expect(result.content).not.toContain("很长的 PRD 正文");
    expect(result.content).not.toContain(ATTACHMENT_BLOCK_START);
  });

  it("图文数组消息只压缩文本 part，图片保留", () => {
    const content = [
      { type: "text" as const, text: `看图\n\n${block([{ name: "spec.md", meta: "text", body: "正文" }])}` },
      { type: "image_url" as const, image_url: { url: "data:image/png;base64,AAAA" } },
    ];
    const result = compactHistoryMessageContent(content);
    expect(result.changed).toBe(true);
    expect(Array.isArray(result.content)).toBe(true);
    const parts = result.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(parts[0]?.text).toContain("[Earlier attachment content compacted: spec.md (text)");
    expect(parts[0]?.text).not.toContain("正文");
    expect(parts[1]?.image_url?.url).toBe("data:image/png;base64,AAAA");
  });

  it("已压缩或无附件消息保持幂等", () => {
    const compacted = compactHistoryMessageContent(
      `问题\n\n[Earlier attachment content compacted: prd.pdf (pdf). Use read_file with path "@attached/<name>" if the content is still needed.]`,
    );
    expect(compacted.changed).toBe(false);
    expect(hasAttachmentBlock("普通消息")).toBe(false);
    const plain = compactHistoryMessageContent("普通消息");
    expect(plain).toEqual({ content: "普通消息", changed: false });
  });
});
