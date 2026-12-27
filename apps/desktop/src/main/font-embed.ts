/**
 * 字体嵌入转换（主进程）：把 TTF / OTF / WOFF / WOFF2 / 字体集 face 转成
 * PowerPoint 接受的嵌入字体部件（EOT / fntdata）。转换交给 `fonteditor-core`。
 *
 * 渲染层需要嵌入字体时经白名单 IPC 把候选（文档内嵌字体 / Geist 字节，或系统字体
 * 族名）发过来，这里只回传转换结果；日志只记族名与字节数，不记字体内容。
 */
import fs from "node:fs";
import path from "node:path";
import { createFont, woff2 } from "fonteditor-core";
import type { FontToEotInput, FontToEotItem, FontToEotRequest, FontToEotResult } from "../shared/ipc";
import { extractFontFace, sniffFontFormat } from "../shared/sfnt";
import { logApp } from "./mcp/log";
import { findSystemFont } from "./system-fonts";

let woff2Ready: Promise<void> | null = null;

function wasmPath(): string {
  const candidates = [
    path.join(__dirname, "woff2.wasm"),
    path.join(__dirname, "chunks", "woff2.wasm"),
    path.join(process.cwd(), "node_modules", "fonteditor-core", "woff2", "woff2.wasm"),
    path.join(process.cwd(), "apps", "desktop", "node_modules", "fonteditor-core", "woff2", "woff2.wasm"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return candidates[0]!;
}

function ensureWoff2(): Promise<void> {
  if (!woff2Ready) {
    woff2Ready = (woff2.init(wasmPath()) as Promise<unknown>).then(() => undefined);
  }
  return woff2Ready;
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function convertToEot(raw: Uint8Array, faceIndex: number): Promise<Uint8Array> {
  let format = sniffFontFormat(raw);
  let bytes = raw;
  if (format === "ttc") {
    const face = extractFontFace(raw, faceIndex);
    if (!face) throw new Error("无法拆出字体集 face");
    bytes = face;
    format = sniffFontFormat(bytes);
  }
  if (format === "eot") return bytes;
  if (format === "woff2") await ensureWoff2();
  if (format !== "ttf" && format !== "otf" && format !== "woff" && format !== "woff2") {
    throw new Error("不支持的字体格式");
  }
  if (format === "ttf") {
    const font = createFont(arrayBufferOf(bytes), { type: "ttf" });
    const eot = font.write({ type: "eot" });
    return new Uint8Array(eot as unknown as ArrayBufferLike);
  }
  const readerType = format === "otf" ? "otf" : format === "woff2" ? "woff2" : "woff";
  const font = createFont(arrayBufferOf(bytes), { type: readerType });
  const ttf = font.write({ type: "ttf" });
  const ttfBytes = new Uint8Array(ttf as unknown as ArrayBufferLike);
  const ttfFont = createFont(arrayBufferOf(ttfBytes), { type: "ttf" });
  const eot = ttfFont.write({ type: "eot" });
  return new Uint8Array(eot as unknown as ArrayBufferLike);
}

async function processItem(item: FontToEotInput): Promise<FontToEotItem> {
  const base = { family: item.family, weight: item.weight, italic: item.italic };
  try {
    let bytes: Uint8Array;
    let faceIndex = item.faceIndex ?? 0;
    if (item.bytes && item.bytes.length > 0) {
      bytes = item.bytes;
    } else {
      const match = await findSystemFont({ family: item.family, weight: item.weight, italic: item.italic });
      if (!match) return { ...base, ok: false, reason: "not-found" };
      bytes = match.bytes;
      faceIndex = match.faceIndex;
    }
    const fntdata = await convertToEot(bytes, faceIndex);
    if (fntdata.length === 0) return { ...base, ok: false, reason: "empty" };
    return { ...base, ok: true, fntdata };
  } catch (error) {
    return { ...base, ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 批量转换字体为 EOT 字节；最多 64 项，单项失败不影响其它项。 */
export async function toEotFonts(request: FontToEotRequest): Promise<FontToEotResult> {
  const items = Array.isArray(request?.items) ? request.items.slice(0, 64) : [];
  const results: FontToEotItem[] = [];
  for (const item of items) {
    const result = await processItem(item);
    results.push(result);
  }
  const failed = results.filter((item) => !item.ok).length;
  if (failed > 0) {
    logApp("warn", "font/embed partial", {
      total: results.length,
      failed,
      families: results.filter((item) => !item.ok).map((item) => item.family),
    });
  }
  return { results };
}
