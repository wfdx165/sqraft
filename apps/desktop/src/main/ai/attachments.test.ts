import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { strToU8, zipSync } from "fflate";
import { MAX_AI_DOCUMENT_BYTES } from "../../shared/ai-files";
import { extractAttachmentText, extractOfficeXmlText } from "./attachments";
import { cjkPdf } from "./attachment-fixtures";
import { pdfjsResourceOptions } from "./pdfjs-resources";

function pdfWithText(text: string, pageCount = 1): Uint8Array {
  const objects: string[] = [];
  const kids: string[] = [];
  // 1: catalog, 2: pages, 3: font, then per page: page + contents
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push("");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    kids.push(`${pageId} 0 R`);
    const stream = text ? `BT /F1 12 Tf 20 100 Td (${text} ${i + 1}) Tj ET` : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>`;
  const all = objects;
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < all.length; i += 1) {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${all[i]}\nendobj\n`;
  }
  // 对象编号与数组顺序一致：1 catalog、2 pages、3 font、4 起逐页
  const xref = body.length;
  body += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

function docx(documentXml: string): Uint8Array {
  return zipSync({ "word/document.xml": strToU8(documentXml) });
}

function pptx(slides: string[], order: number[] = slides.map((_, index) => index)): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "ppt/presentation.xml": strToU8(
      `<p:presentation><p:sldIdLst>${order
        .map((index, position) => `<p:sldId id="${256 + position}" r:id="rId${index + 1}"/>`)
        .join("")}</p:sldIdLst></p:presentation>`,
    ),
    "ppt/_rels/presentation.xml.rels": strToU8(
      `<Relationships>${slides
        .map(
          (_, index) =>
            `<Relationship Id="rId${index + 1}" Type="slide" Target="slides/slide${index + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    ),
  };
  slides.forEach((text, index) => {
    entries[`ppt/slides/slide${index + 1}.xml`] = strToU8(
      `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
  });
  return zipSync(entries);
}

describe("Office XML 文本提取", () => {
  it("Word 标题、段落、制表与表格", () => {
    const xml = `<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title &amp; Intro</w:t></w:r></w:p>
      <w:p><w:r><w:t>Line one</w:t></w:r><w:r><w:tab/><w:t>Tabbed</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><w:t>End</w:t></w:r></w:p>
    </w:body></w:document>`;
    expect(extractOfficeXmlText(xml, "w", true)).toBe(
      "# Title & Intro\nLine one\tTabbed\nA1 | B1\nA2 | B2\nEnd",
    );
  });
});

describe("文档附件解析", () => {
  it("DOCX 提取段落/标题/表格文本", async () => {
    const bytes = docx(
      `<w:document><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>设计规范</w:t></w:r></w:p>
        <w:p><w:r><w:t>主色 #3366ff</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>按钮</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>圆角 8</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`,
    );
    const result = await extractAttachmentText("spec.docx", bytes);
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("docx");
    expect(result.content).toBe("## 设计规范\n主色 #3366ff\n按钮 | 圆角 8");
    expect(result.truncated).toBe(false);
  });

  it("PPTX 按 presentation 顺序提取幻灯片文本", async () => {
    const bytes = pptx(["First slide\nA", "Second slide\nB"], [1, 0]);
    const result = await extractAttachmentText("deck.pptx", bytes);
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("pptx");
    expect(result.pages).toBe(2);
    expect(result.content).toContain("--- Slide 1 ---\nSecond slide\nB");
    expect(result.content).toContain("--- Slide 2 ---\nFirst slide\nA");
  });

  it("PDF 按页提取文本并返回页数", async () => {
    const result = await extractAttachmentText("doc.pdf", pdfWithText("Hello PDF", 2));
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("pdf");
    expect(result.pages).toBe(2);
    expect(result.content).toContain("--- Page 1 ---");
    expect(result.content).toContain("Hello PDF 1");
    expect(result.content).toContain("--- Page 2 ---");
    expect(result.content).toContain("Hello PDF 2");
  });

  it("中文 CID PDF 通过本地 CMap/字体工厂提取文本", async () => {
    const require = createRequire(import.meta.url);
    const resources = pdfjsResourceOptions(dirname(require.resolve("pdfjs-dist/package.json")));
    expect(resources.cMapUrl).toContain("/cmaps/");
    expect(resources.standardFontDataUrl).toContain("/standard_fonts/");
    expect(resources.useWorkerFetch).toBe(false);
    expect(resources.BinaryDataFactory).toBeDefined();
    const result = await extractAttachmentText("cjk.pdf", cjkPdf(), resources);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("你好");
  });

  it("扫描版 PDF、损坏文件、空文档与旧版 Office 返回明确错误", async () => {
    const scanned = await extractAttachmentText("scan.pdf", pdfWithText("", 1));
    expect(scanned).toMatchObject({ ok: false, code: "scanned" });

    const corruptPdf = await extractAttachmentText("bad.pdf", new Uint8Array([1, 2, 3]));
    expect(corruptPdf).toMatchObject({ ok: false, code: "corrupt" });

    const corruptDocx = await extractAttachmentText("bad.docx", new Uint8Array([1, 2, 3]));
    expect(corruptDocx).toMatchObject({ ok: false, code: "corrupt" });

    const emptyDocx = await extractAttachmentText(
      "empty.docx",
      docx(`<w:document><w:body><w:p/></w:body></w:document>`),
    );
    expect(emptyDocx).toMatchObject({ ok: false, code: "empty" });

    const emptyPptx = await extractAttachmentText("empty.pptx", pptx([]));
    expect(emptyPptx).toMatchObject({ ok: false, code: "corrupt" });

    const legacy = await extractAttachmentText("old.doc", new Uint8Array([1]));
    expect(legacy).toMatchObject({ ok: false, code: "legacy_office" });

    const legacyPpt = await extractAttachmentText("old.ppt", new Uint8Array([1]));
    expect(legacyPpt).toMatchObject({ ok: false, code: "legacy_office" });
  });

  it("加密 PDF 返回 encrypted 错误", async () => {
    const zeros = "0".repeat(64);
    const id = "0".repeat(32);
    const encrypted = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
4 0 obj << /Filter /Standard /V 1 /R 2 /O <${zeros}> /U <${zeros}> /P -4 >> endobj
trailer << /Root 1 0 R /Encrypt 4 0 R /ID [<${id}><${id}>] >>
%%EOF`);
    const result = await extractAttachmentText("locked.pdf", encrypted);
    expect(result).toMatchObject({ ok: false, code: "encrypted" });
  });

  it("超过 20MB 的文档直接拒绝", async () => {
    const tooLarge = await extractAttachmentText("big.pdf", new Uint8Array(MAX_AI_DOCUMENT_BYTES + 1));
    expect(tooLarge).toMatchObject({ ok: false, code: "too_large" });
  });
});
