/**
 * Agent 附件解析（纯 Node，不依赖 electron）：
 * - PDF：unpdf（PDF.js serverless build）按页提取文本，不做 OCR / 解密；
 * - DOCX / PPTX：fflate 只解压需要的 Office XML，提取段落 / 表格 / 幻灯片文本；
 * - 输出统一限制在 1MB 字符内，超限标记 truncated；不执行宏、不访问网络。
 */
import { strFromU8, unzipSync } from "fflate";
import { getDocumentProxy } from "unpdf";
import {
  MAX_AI_DOCUMENT_BYTES,
  MAX_AI_DOCUMENT_PAGES,
  MAX_AI_EXTRACTED_CHARS,
  aiAttachmentKindOf,
  isAiLegacyOfficeFile,
  type AiAttachmentErrorCode,
} from "../../shared/ai-files";
import type { AiExtractAttachmentResult } from "../../shared/ipc";
import type { PdfjsResourceOptions } from "./pdfjs-resources";

export const MAX_OFFICE_ZIP_ENTRIES = 5000;
export const MAX_OFFICE_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_OFFICE_XML_BYTES = 20 * 1024 * 1024;

class AttachmentError extends Error {
  constructor(readonly code: AiAttachmentErrorCode, message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

function fail(code: AiAttachmentErrorCode, message: string): AiExtractAttachmentResult {
  return { ok: false, code, error: message };
}

function capText(content: string, alreadyTruncated = false): { content: string; truncated: boolean } {
  const normalized = content.replace(/\r\n?/g, "\n");
  if (normalized.length > MAX_AI_EXTRACTED_CHARS) {
    return { content: normalized.slice(0, MAX_AI_EXTRACTED_CHARS), truncated: true };
  }
  return { content: normalized, truncated: alreadyTruncated };
}

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "amp":
        return "&";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const code = entity.startsWith("#x") || entity.startsWith("#X")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
        try {
          return String.fromCodePoint(code);
        } catch {
          return "";
        }
      }
    }
  });
}

function headingPrefix(styleValue: string): string {
  const value = styleValue.trim();
  if (/^title$/i.test(value)) return "# ";
  const match = /^heading\s*(\d+)$/i.exec(value);
  if (!match) return "";
  const level = Math.min(6, Math.max(1, Number.parseInt(match[1]!, 10)));
  return `${"#".repeat(level)} `;
}

/**
 * 从 Office XML（Word 的 word/document.xml 或 PowerPoint 的幻灯片 XML）提取文本。
 * 只识别段落 / 文本 run / 换行 / 制表 / 表格单元与 Word 标题样式，其他结构忽略。
 */
export function extractOfficeXmlText(xml: string, ns: "w" | "a", headingStyles = false): string {
  const tokens = xml.match(/<[^>]+>|[^<]+/g) ?? [];
  const lines: string[] = [];
  const rowCells: string[] = [];
  let cellParagraphs: string[] = [];
  let paragraph = "";
  let inText = false;
  let cellDepth = 0;
  let tableDepth = 0;
  let currentHeading = "";

  const closeParagraph = (): void => {
    const text = paragraph.trim();
    if (text) {
      if (cellDepth > 0) cellParagraphs.push(text);
      else lines.push(`${currentHeading}${text}`);
    }
    paragraph = "";
    currentHeading = "";
  };

  for (const token of tokens) {
    if (!token.startsWith("<")) {
      if (inText) paragraph += decodeXmlEntities(token);
      continue;
    }
    if (token.startsWith("<!") || token.startsWith("<?")) continue;
    const closing = token.startsWith("</");
    const selfClosing = !closing && token.endsWith("/>");
    const body = closing ? token.slice(2, -1) : token.slice(1, token.endsWith("/>") ? -2 : -1);
    const spaceIndex = body.search(/[\s/]/);
    const tagName = (spaceIndex >= 0 ? body.slice(0, spaceIndex) : body).trim();
    const is = (name: string): boolean => tagName === `${ns}:${name}`;

    if (closing) {
      if (is("t")) inText = false;
      else if (is("p")) closeParagraph();
      else if (is("tc")) {
        if (cellDepth > 0) {
          cellDepth -= 1;
          rowCells.push(cellParagraphs.join(" ").trim());
          cellParagraphs = [];
        }
      } else if (is("tr")) {
        if (rowCells.length > 0) lines.push(rowCells.join(" | "));
        rowCells.length = 0;
      } else if (is("tbl")) {
        tableDepth = Math.max(0, tableDepth - 1);
      }
      continue;
    }

    if (is("t")) {
      if (!selfClosing) inText = true;
    } else if (is("tab")) {
      paragraph += "\t";
    } else if (is("br")) {
      paragraph += "\n";
    } else if (is("p")) {
      paragraph = "";
      currentHeading = "";
    } else if (is("pStyle") && headingStyles) {
      const value = /\b[wW]:val="([^"]*)"/.exec(body)?.[1] ?? /\bval="([^"]*)"/.exec(body)?.[1] ?? "";
      currentHeading = headingPrefix(value);
    } else if (is("tbl")) {
      tableDepth += 1;
    } else if (is("tr")) {
      rowCells.length = 0;
    } else if (is("tc")) {
      cellDepth += 1;
      cellParagraphs = [];
    }
  }
  void tableDepth;
  return lines.join("\n").trim();
}

function unzipOffice(
  bytes: Uint8Array,
  accept: (name: string) => boolean,
): Record<string, Uint8Array> {
  let entries = 0;
  let total = 0;
  let tooLarge = false;
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(bytes, {
      filter: (info) => {
        entries += 1;
        total += info.originalSize;
        if (
          entries > MAX_OFFICE_ZIP_ENTRIES ||
          total > MAX_OFFICE_UNCOMPRESSED_BYTES ||
          info.originalSize > MAX_OFFICE_UNCOMPRESSED_BYTES
        ) {
          tooLarge = true;
          return false;
        }
        return accept(info.name);
      },
    });
  } catch {
    throw new AttachmentError("corrupt", "文件损坏或无法解析");
  }
  if (tooLarge) throw new AttachmentError("zip_too_large", "文档解压后体积过大");
  for (const data of Object.values(extracted)) {
    if (data.length > MAX_OFFICE_XML_BYTES) {
      throw new AttachmentError("zip_too_large", "文档解压后体积过大");
    }
  }
  return extracted;
}

function extractDocx(bytes: Uint8Array): AiExtractAttachmentResult {
  const files = unzipOffice(bytes, (name) => name === "word/document.xml");
  const xmlBytes = files["word/document.xml"];
  if (!xmlBytes) throw new AttachmentError("corrupt", "不是有效的 .docx 文件");
  const xml = strFromU8(xmlBytes);
  const text = extractOfficeXmlText(xml, "w", true);
  if (!text) throw new AttachmentError("empty", "文档没有可提取的文本");
  const capped = capText(text);
  return { ok: true, kind: "docx", content: capped.content, truncated: capped.truncated };
}

function slideNumber(path: string): number {
  const match = /slide(\d+)\.xml$/i.exec(path);
  return match ? Number.parseInt(match[1]!, 10) : 0;
}

function pptxSlideOrder(files: Record<string, Uint8Array>): string[] {
  const allSlides = Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
  const presentationBytes = files["ppt/presentation.xml"];
  const relsBytes = files["ppt/_rels/presentation.xml.rels"];
  if (!presentationBytes || !relsBytes) return allSlides;

  const relMap = new Map<string, string>();
  const relsXml = strFromU8(relsBytes);
  for (const tag of relsXml.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /\bId="([^"]+)"/i.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/i.exec(tag)?.[1];
    if (!id || !target) continue;
    if (/^[a-z]+:/i.test(target)) continue;
    const normalized = target.startsWith("/")
      ? target.slice(1)
      : target.startsWith("ppt/")
        ? target
        : `ppt/${target.replace(/^\.\//, "")}`;
    relMap.set(id, normalized.replace(/\/\.\//g, "/"));
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  const presentationXml = strFromU8(presentationBytes);
  for (const tag of presentationXml.match(/<p:sldId\b[^>]*>/g) ?? []) {
    const rid = /\br:id="([^"]+)"/i.exec(tag)?.[1] ?? /\bid="(rId[^"]+)"/i.exec(tag)?.[1];
    if (!rid) continue;
    const target = relMap.get(rid);
    if (!target || seen.has(target) || !target.startsWith("ppt/slides/")) continue;
    if (!allSlides.includes(target)) continue;
    ordered.push(target);
    seen.add(target);
  }
  for (const slide of allSlides) {
    if (!seen.has(slide)) ordered.push(slide);
  }
  return ordered;
}

function extractPptx(bytes: Uint8Array): AiExtractAttachmentResult {
  const files = unzipOffice(
    bytes,
    (name) =>
      name === "ppt/presentation.xml" ||
      name === "ppt/_rels/presentation.xml.rels" ||
      /^ppt\/slides\/slide\d+\.xml$/i.test(name),
  );
  const slides = pptxSlideOrder(files);
  if (slides.length === 0) throw new AttachmentError("corrupt", "不是有效的 .pptx 文件");
  const totalSlides = slides.length;
  const limit = Math.min(totalSlides, MAX_AI_DOCUMENT_PAGES);
  const blocks: string[] = [];
  for (let i = 0; i < limit; i += 1) {
    const data = files[slides[i]!];
    if (!data) continue;
    const text = extractOfficeXmlText(strFromU8(data), "a", false);
    if (text) blocks.push(`--- Slide ${i + 1} ---\n${text}`);
  }
  if (blocks.length === 0) throw new AttachmentError("empty", "演示文稿没有可提取的文本");
  const capped = capText(blocks.join("\n\n"), totalSlides > limit);
  return {
    ok: true,
    kind: "pptx",
    content: capped.content,
    truncated: capped.truncated,
    pages: totalSlides,
  };
}

type PdfTextItem = { str?: unknown; hasEOL?: unknown };

async function extractPdf(
  bytes: Uint8Array,
  resources: PdfjsResourceOptions = {},
): Promise<AiExtractAttachmentResult> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, ...resources });
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === "PasswordException") throw new AttachmentError("encrypted", "PDF 已加密，暂不支持解析");
    throw new AttachmentError("corrupt", "PDF 文件损坏或无法解析");
  }
  try {
    const totalPages = pdf.numPages;
    if (!totalPages) throw new AttachmentError("empty", "PDF 没有可提取的文本");
    const limit = Math.min(totalPages, MAX_AI_DOCUMENT_PAGES);
    const blocks: string[] = [];
    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const items = (content.items ?? []) as PdfTextItem[];
      const text = items
        .map((item) => {
          if (typeof item.str !== "string") return "";
          return item.str + (item.hasEOL === true ? "\n" : "");
        })
        .join("")
        .trim();
      if (text) blocks.push(`--- Page ${pageNumber} ---\n${text}`);
    }
    if (blocks.length === 0) throw new AttachmentError("scanned", "PDF 没有可提取的文本（可能是扫描件）");
    const capped = capText(blocks.join("\n\n"), totalPages > limit);
    return {
      ok: true,
      kind: "pdf",
      content: capped.content,
      truncated: capped.truncated,
      pages: totalPages,
    };
  } finally {
    try {
      await pdf.loadingTask?.destroy?.();
    } catch {
      // 释放失败不影响已提取文本
    }
  }
}

export async function extractAttachmentText(
  name: string,
  bytes: Uint8Array,
  pdfResources: PdfjsResourceOptions = {},
): Promise<AiExtractAttachmentResult> {
  const kind = aiAttachmentKindOf(name);
  if (!kind || kind === "text") {
    if (isAiLegacyOfficeFile(name)) return fail("legacy_office", "不支持旧版 .doc / .ppt，请另存为 .docx / .pptx 或 PDF");
    return fail("unsupported", "不支持的文件类型");
  }
  if (bytes.length > MAX_AI_DOCUMENT_BYTES) return fail("too_large", "文件超过 20MB 上限");
  if (bytes.length === 0) return fail("corrupt", "文件为空");
  try {
    if (kind === "pdf") return await extractPdf(bytes, pdfResources);
    if (kind === "docx") return extractDocx(bytes);
    return extractPptx(bytes);
  } catch (error) {
    if (error instanceof AttachmentError) return fail(error.code, error.message);
    return fail("unreadable", "无法解析文件");
  }
}
