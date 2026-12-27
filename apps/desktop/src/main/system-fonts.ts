/**
 * 系统字体目录扫描与匹配（主进程）：按族名 / 字重 / 样式挑出最接近的本机字体文件。
 * 只在主进程读写文件，渲染层不接触路径。
 *
 * 扫描异步化且只读 sfnt 头 + name / OS/2 / head 三张表，不整份读入大字体文件。
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseFaceMetaFromTables,
  parseTableDirectory,
  sniffFontFormat,
  ttcFaceOffsets,
  type SfntFaceMeta,
} from "../shared/sfnt";
import { logApp } from "./mcp/log";

export type SystemFontFormat = "ttf" | "otf" | "ttc";

export interface IndexedSystemFace {
  filePath: string;
  format: SystemFontFormat;
  faceIndex: number;
  meta: SfntFaceMeta;
}

export interface SystemFontMatch {
  bytes: Uint8Array;
  format: SystemFontFormat;
  faceIndex: number;
}

const FONT_EXTENSIONS = new Set([".ttf", ".otf", ".ttc", ".otc"]);
const MAX_NAME_TABLE = 1024 * 1024;
const MAX_TABLE_RECORDS = 4096;
const SCAN_CONCURRENCY = 8;

let indexPromise: Promise<IndexedSystemFace[]> | null = null;

function platformFontDirs(): string[] {
  if (process.platform === "darwin") {
    return [
      "/System/Library/Fonts",
      "/System/Library/Fonts/Supplemental",
      "/Library/Fonts",
      path.join(os.homedir(), "Library/Fonts"),
    ];
  }
  if (process.platform === "win32") {
    const windir = process.env.WINDIR ?? "C:\\Windows";
    const local = process.env.LOCALAPPDATA;
    return [
      path.join(windir, "Fonts"),
      ...(local ? [path.join(local, "Microsoft", "Windows", "Fonts")] : []),
    ];
  }
  return [
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    path.join(os.homedir(), ".local/share/fonts"),
    path.join(os.homedir(), ".fonts"),
  ];
}

async function collectFiles(dir: string, out: string[], depth: number): Promise<void> {
  if (depth > 3) return;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, out, depth + 1);
    } else if (entry.isFile() && FONT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
}

async function readRange(handle: fsp.FileHandle, offset: number, length: number): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead).slice();
}

function u16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

async function readFileFaces(filePath: string): Promise<IndexedSystemFace[]> {
  const handle = await fsp.open(filePath, "r");
  try {
    const stat = await handle.stat();
    const size = stat.size;
    const prefix = await readRange(handle, 0, Math.min(12 + 256 * 4, size));
    const sniffed = sniffFontFormat(prefix);
    const format: SystemFontFormat | null =
      sniffed === "ttc" ? "ttc" : sniffed === "otf" ? "otf" : sniffed === "ttf" ? "ttf" : null;
    if (!format) return [];
    let offsets: number[];
    if (format === "ttc") {
      offsets = ttcFaceOffsets(prefix) ?? [];
    } else {
      offsets = [0];
    }
    const faces: IndexedSystemFace[] = [];
    for (let faceIndex = 0; faceIndex < offsets.length; faceIndex += 1) {
      const faceOffset = offsets[faceIndex]!;
      if (faceOffset + 12 > size) continue;
      const header = await readRange(handle, faceOffset, 12);
      if (header.length < 12) continue;
      const numTables = u16(header, 4);
      if (numTables <= 0 || numTables > MAX_TABLE_RECORDS) continue;
      const directory = await readRange(handle, faceOffset, 12 + numTables * 16);
      const records = parseTableDirectory(directory, 0);
      if (!records) continue;
      const slice = async (tag: string, cap: number): Promise<Uint8Array | undefined> => {
        const record = records.find((item) => item.tag === tag);
        if (!record) return undefined;
        if (record.offset < 0 || record.offset >= size) return undefined;
        const length = Math.min(record.length, cap, size - record.offset);
        if (length <= 0) return undefined;
        return readRange(handle, record.offset, length);
      };
      const [name, os2, head] = await Promise.all([
        slice("name", MAX_NAME_TABLE),
        slice("OS/2", 256),
        slice("head", 64),
      ]);
      const meta = parseFaceMetaFromTables({ name, os2, head });
      if (meta) faces.push({ filePath, format, faceIndex, meta });
    }
    return faces;
  } finally {
    await handle.close();
  }
}

async function buildIndexFromDirs(dirs: readonly string[]): Promise<IndexedSystemFace[]> {
  const files: string[] = [];
  for (const dir of dirs) await collectFiles(dir, files, 0);
  const results: IndexedSystemFace[][] = new Array(files.length).fill([]);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= files.length) return;
      try {
        results[index] = await readFileFaces(files[index]!);
      } catch {
        results[index] = [];
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, Math.max(1, files.length)) }, worker));
  return results.flat().sort((a, b) => a.filePath.localeCompare(b.filePath) || a.faceIndex - b.faceIndex);
}

function systemFontIndex(): Promise<IndexedSystemFace[]> {
  if (!indexPromise) {
    const started = Date.now();
    indexPromise = buildIndexFromDirs(platformFontDirs())
      .then((faces) => {
        logApp("info", "font/index built", { faces: faces.length, ms: Date.now() - started });
        return faces;
      })
      .catch((error: unknown) => {
        indexPromise = null;
        throw error;
      });
  }
  return indexPromise;
}

/** 仅测试用：清掉系统字体索引缓存。 */
export function resetSystemFontIndexForTests(): void {
  indexPromise = null;
}

/** 在给定目录里按查询挑字体（测试用；生产走平台字体目录）。 */
export async function findSystemFontInDirs(
  query: SystemFontQuery,
  dirs: readonly string[],
): Promise<SystemFontMatch | null> {
  const faces = await buildIndexFromDirs(dirs);
  return readMatch(pickSystemFace(faces, query));
}

export interface SystemFontQuery {
  family: string;
  weight: number;
  italic: boolean;
}

/** 按族名（不区分大小写，含本地化别名）+ 样式 + 最近字重挑一个系统字体；找不到返回 null。 */
export async function findSystemFont(query: SystemFontQuery): Promise<SystemFontMatch | null> {
  const faces = await systemFontIndex();
  return readMatch(pickSystemFace(faces, query));
}

function pickSystemFace(faces: readonly IndexedSystemFace[], query: SystemFontQuery): IndexedSystemFace | null {
  const targetFamily = query.family.trim().toLowerCase();
  if (!targetFamily) return null;
  const matches = faces.filter((face) => {
    if (face.meta.family.trim().toLowerCase() === targetFamily) return true;
    return face.meta.familyAliases.some((alias) => alias.trim().toLowerCase() === targetFamily);
  });
  if (matches.length === 0) return null;
  const score = (face: IndexedSystemFace): number => {
    let value = 0;
    if (face.meta.family.trim().toLowerCase() === targetFamily) value += 5;
    if (face.meta.italic === query.italic) value += 100;
    value -= Math.min(50, Math.abs(face.meta.weight - query.weight) / 20);
    if (query.weight >= 600 && face.meta.weight >= 600) value += 10;
    if (query.weight < 600 && face.meta.weight < 600) value += 10;
    return value;
  };
  let best = matches[0]!;
  let bestScore = score(best);
  for (const face of matches.slice(1)) {
    const next = score(face);
    if (next > bestScore) {
      best = face;
      bestScore = next;
    }
  }
  return best;
}

async function readMatch(face: IndexedSystemFace | null): Promise<SystemFontMatch | null> {
  if (!face) return null;
  try {
    const bytes = new Uint8Array(await fsp.readFile(face.filePath));
    return { bytes, format: face.format, faceIndex: face.faceIndex };
  } catch {
    return null;
  }
}
