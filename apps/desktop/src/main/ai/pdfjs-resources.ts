/**
 * PDF.js 运行时资源（CMap 与标准字体）：用本地 fs 工厂读取，避免打包后 import.meta.resolve 失效、
 * 以及 Electron utilityProcess 里 PDF.js 把环境误判为非 Node 后走 fetch / file:// 失败。
 *
 * unpdf 内置的 PDF.js 5.x 用 `BinaryDataFactory` 读取 CMap / 标准字体（旧 API 的
 * CMapReaderFactory / StandardFontDataFactory 在新版已被移除）；显式设 `useWorkerFetch: false`
 * 保证所有进程环境都走这个本地工厂。
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** 找含 cmaps 与 standard_fonts 的 pdfjs-dist 资源目录；缺失返回 null。 */
export function findPdfjsResourceDir(candidates: readonly string[]): string | null {
  for (const dir of candidates) {
    if (existsSync(join(dir, "cmaps")) && existsSync(join(dir, "standard_fonts"))) return dir;
  }
  return null;
}

interface BinaryDataFactoryOptions {
  cMapUrl?: string | null;
  standardFontDataUrl?: string | null;
  wasmUrl?: string | null;
}

interface BinaryDataRequest {
  kind: string;
  filename: string;
}

export class LocalBinaryDataFactory {
  private readonly baseUrls: Record<string, string | null>;

  constructor({ cMapUrl = null, standardFontDataUrl = null, wasmUrl = null }: BinaryDataFactoryOptions = {}) {
    this.baseUrls = { cMapUrl, standardFontDataUrl, wasmUrl };
  }

  async fetch({ kind, filename }: BinaryDataRequest): Promise<Uint8Array> {
    const base = this.baseUrls[kind];
    if (typeof base !== "string" || !base) throw new Error(`${kind} is required`);
    const data = await readFile(join(base, filename));
    return new Uint8Array(data);
  }
}

export interface PdfjsResourceOptions {
  standardFontDataUrl?: string;
  cMapUrl?: string;
  cMapPacked?: boolean;
  disableFontFace?: boolean;
  useWorkerFetch?: boolean;
  BinaryDataFactory?: typeof LocalBinaryDataFactory;
}

export function pdfjsResourceOptions(baseDir: string | null | undefined): PdfjsResourceOptions {
  if (!baseDir) return {};
  const withSlash = (path: string): string => (path.endsWith("/") ? path : `${path}/`);
  return {
    disableFontFace: true,
    standardFontDataUrl: withSlash(join(baseDir, "standard_fonts")),
    cMapUrl: withSlash(join(baseDir, "cmaps")),
    cMapPacked: true,
    useWorkerFetch: false,
    BinaryDataFactory: LocalBinaryDataFactory,
  };
}
