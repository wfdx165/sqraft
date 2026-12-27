/**
 * SFNT 字体字节的纯函数工具：探测容器格式、读取 face 元信息、从 `.ttc` / `.otc`
 * 字体集里拆出单个 face 成独立 TTF / OTF 字节。
 *
 * 不依赖 Node / DOM，主进程与测试共用；转换本身（woff / woff2 / otf → EOT）交给
 * `fonteditor-core`。
 */

export type SfntContainerFormat = "ttf" | "otf" | "ttc" | "woff" | "woff2" | "eot" | "unknown";

export interface SfntFaceMeta {
  /** 规范族名：优先 Windows 英文（0x0409）记录 */
  family: string;
  /** 全部族名（含本地化名与 typographic family），供系统字体匹配使用 */
  familyAliases: string[];
  subfamily: string;
  weight: number;
  italic: boolean;
}

export interface SfntFaceEntry {
  /** face 在字体集里的序号（单字体为 0） */
  index: number;
  meta: SfntFaceMeta;
}

export interface SfntTableRecord {
  tag: string;
  /** 相对文件开头的绝对偏移 */
  offset: number;
  length: number;
}

/** 解析用到的表切片：主进程只读这几张表，避免整份读入大字体文件。 */
export interface SfntTableSlices {
  name?: Uint8Array;
  os2?: Uint8Array;
  head?: Uint8Array;
}

function tagAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0);
}

/** 按文件头 magic 判断容器格式。 */
export function sniffFontFormat(bytes: Uint8Array): SfntContainerFormat {
  if (bytes.length < 4) return "unknown";
  const tag = tagAt(bytes, 0);
  if (tag === "ttcf") return "ttc";
  if (tag === "wOFF") return "woff";
  if (tag === "wOF2") return "woff2";
  if (tag === "OTTO") return "otf";
  if (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return "ttf";
  if (tag === "true") return "ttf";
  if (bytes.length >= 36 && bytes[34] === 0x4c && bytes[35] === 0x50) return "eot";
  return "unknown";
}

function u16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) * 0x1000000 +
    (((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0))
  );
}

/** 字体集（TTC）里的 face 起始偏移；非字体集返回 null。 */
export function ttcFaceOffsets(bytes: Uint8Array): number[] | null {
  if (sniffFontFormat(bytes) !== "ttc" || bytes.length < 12) return null;
  const numFonts = u32(bytes, 8);
  if (numFonts <= 0 || numFonts > 256) return null;
  if (12 + numFonts * 4 > bytes.length) return null;
  const offsets: number[] = [];
  for (let index = 0; index < numFonts; index += 1) offsets.push(u32(bytes, 12 + index * 4));
  return offsets;
}

/** 解析一个 sfnt face 的 table directory（偏移相对文件开头）。 */
export function parseTableDirectory(bytes: Uint8Array, faceOffset = 0): SfntTableRecord[] | null {
  if (faceOffset + 12 > bytes.length) return null;
  const numTables = u16(bytes, faceOffset + 4);
  if (numTables <= 0 || numTables > 4096) return null;
  const records: SfntTableRecord[] = [];
  for (let index = 0; index < numTables; index += 1) {
    const entry = faceOffset + 12 + index * 16;
    if (entry + 16 > bytes.length) return null;
    records.push({
      tag: tagAt(bytes, entry),
      offset: u32(bytes, entry + 8),
      length: u32(bytes, entry + 12),
    });
  }
  return records;
}

function tableRecords(bytes: Uint8Array, faceOffset: number): SfntTableRecord[] | null {
  return parseTableDirectory(bytes, faceOffset);
}

/* ---------- name / OS/2 / head 表 ---------- */

// MacRoman 高半区（0x80–0xFF）字符表；低半区与 ASCII 相同
const MAC_ROMAN_HIGH =
  "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂Σ∏π∫ªºΩæø" +
  "¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ" +
  "\u00f0ÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

function decodeNameString(bytes: Uint8Array, platformId: number, start: number, length: number): string {
  const end = Math.min(bytes.length, start + length);
  if (start < 0 || start >= end) return "";
  if (platformId === 3 || platformId === 0) {
    let out = "";
    for (let i = start; i + 1 < end; i += 2) {
      out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return out;
  }
  if (platformId === 1) {
    let out = "";
    for (let i = start; i < end; i += 1) {
      const code = bytes[i]!;
      out += code < 0x80 ? String.fromCharCode(code) : (MAC_ROMAN_HIGH[code - 0x80] ?? "?");
    }
    return out;
  }
  let out = "";
  for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

function nameRecordScore(platformId: number, languageId: number): number {
  if (platformId === 3 && languageId === 0x0409) return 500;
  if (platformId === 3 && languageId === 0x0000) return 400;
  if (platformId === 1 && languageId === 0x0000) return 350;
  if (platformId === 0) return 300;
  if (platformId === 3) return 200;
  if (platformId === 1) return 100;
  return 50;
}

interface ParsedNameTable {
  family: string;
  familyAliases: string[];
  subfamily: string;
}

export function parseNameTable(table: Uint8Array): ParsedNameTable | null {
  if (table.length < 6) return null;
  const count = u16(table, 2);
  const stringOffset = u16(table, 4);
  const families: { text: string; score: number }[] = [];
  const typographicFamilies: { text: string; score: number }[] = [];
  const subfamilies: { text: string; score: number }[] = [];
  const typographicSubfamilies: { text: string; score: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    const rec = 6 + index * 12;
    if (rec + 12 > table.length) break;
    const platformId = u16(table, rec);
    const languageId = u16(table, rec + 4);
    const nameId = u16(table, rec + 6);
    if (nameId !== 1 && nameId !== 2 && nameId !== 16 && nameId !== 17) continue;
    const length = u16(table, rec + 8);
    const offset = stringOffset + u16(table, rec + 10);
    const text = decodeNameString(table, platformId, offset, length).replace(/\u0000/g, "").trim();
    if (!text) continue;
    const entry = { text, score: nameRecordScore(platformId, languageId) };
    if (nameId === 1) families.push(entry);
    else if (nameId === 16) typographicFamilies.push(entry);
    else if (nameId === 2) subfamilies.push(entry);
    else typographicSubfamilies.push(entry);
  }
  if (families.length === 0 && typographicFamilies.length === 0) return null;
  const pickCanonical = (list: { text: string; score: number }[]): string => {
    let best = list[0]!.text;
    let bestScore = list[0]!.score;
    for (const entry of list.slice(1)) {
      if (entry.score > bestScore) {
        best = entry.text;
        bestScore = entry.score;
      }
    }
    return best;
  };
  const canonicalFamily = families.length > 0 ? pickCanonical(families) : pickCanonical(typographicFamilies);
  const canonicalSubfamily =
    subfamilies.length > 0
      ? pickCanonical(subfamilies)
      : typographicSubfamilies.length > 0
        ? pickCanonical(typographicSubfamilies)
        : "";
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const entry of [canonicalFamily, ...families.map((item) => item.text), ...typographicFamilies.map((item) => item.text)]) {
    const key = entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(entry);
  }
  return { family: canonicalFamily, familyAliases: aliases, subfamily: canonicalSubfamily };
}

export function parseOs2Table(table: Uint8Array): { weight: number; italic: boolean } | null {
  if (table.length < 64) return null;
  const os2Weight = u16(table, 4);
  const weight = os2Weight >= 1 && os2Weight <= 1000 ? os2Weight : 400;
  const fsSelection = u16(table, 62);
  return { weight, italic: Boolean(fsSelection & 0x0001) };
}

export function parseHeadTable(table: Uint8Array): { italic: boolean } | null {
  if (table.length < 46) return null;
  const macStyle = u16(table, 44);
  return { italic: Boolean(macStyle & 0x0002) };
}

/** 由 name / OS/2 / head 三张表的切片解析 face 元信息（主进程只读这几张表时用）。 */
export function parseFaceMetaFromTables(slices: SfntTableSlices): SfntFaceMeta | null {
  if (!slices.name) return null;
  const names = parseNameTable(slices.name);
  if (!names) return null;
  const os2 = slices.os2 ? parseOs2Table(slices.os2) : null;
  const head = slices.head ? parseHeadTable(slices.head) : null;
  const weight = os2?.weight ?? 400;
  const italic =
    Boolean(os2?.italic) || Boolean(head?.italic) || /italic|oblique/i.test(names.subfamily);
  return {
    family: names.family,
    familyAliases: names.familyAliases,
    subfamily: names.subfamily,
    weight,
    italic,
  };
}

function readFaceMeta(bytes: Uint8Array, faceOffset: number): SfntFaceMeta | null {
  const records = tableRecords(bytes, faceOffset);
  if (!records) return null;
  const byTag = new Map(records.map((record) => [record.tag, record]));
  const slice = (tag: string): Uint8Array | undefined => {
    const record = byTag.get(tag);
    if (!record) return undefined;
    const end = Math.min(bytes.length, record.offset + record.length);
    if (record.offset < 0 || record.offset >= end) return undefined;
    return bytes.subarray(record.offset, end);
  };
  return parseFaceMetaFromTables({ name: slice("name"), os2: slice("OS/2"), head: slice("head") });
}

/** 列出一个字体文件（TTF / OTF / TTC / OTC）里所有 face 的元信息。 */
export function listFontFaces(bytes: Uint8Array): SfntFaceEntry[] | null {
  const format = sniffFontFormat(bytes);
  if (format === "ttc") {
    const offsets = ttcFaceOffsets(bytes);
    if (!offsets) return null;
    const entries: SfntFaceEntry[] = [];
    for (let index = 0; index < offsets.length; index += 1) {
      const meta = readFaceMeta(bytes, offsets[index]!);
      if (meta) entries.push({ index, meta });
    }
    return entries;
  }
  if (format === "ttf" || format === "otf") {
    const meta = readFaceMeta(bytes, 0);
    return meta ? [{ index: 0, meta }] : null;
  }
  return null;
}

/* ---------- 字体集拆 face ---------- */

function align4(value: number): number {
  return (value + 3) & ~3;
}

function sumUint32(bytes: Uint8Array, length: number): number {
  let sum = 0;
  for (let offset = 0; offset < length; offset += 4) {
    const word =
      (bytes[offset] ?? 0) * 0x1000000 +
      (((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0));
    sum = (sum + word) >>> 0;
  }
  return sum >>> 0;
}

/**
 * 从字体集里拆出指定 face 成独立 sfnt（TTF / OTF）。
 * 单字体原样返回副本；失败返回 null。会重算表偏移与 head.checkSumAdjustment。
 */
export function extractFontFace(bytes: Uint8Array, index = 0): Uint8Array | null {
  const format = sniffFontFormat(bytes);
  if (format === "ttf" || format === "otf") return bytes.slice();
  if (format !== "ttc") return null;
  const offsets = ttcFaceOffsets(bytes);
  if (!offsets || index < 0 || index >= offsets.length) return null;
  const faceOffset = offsets[index]!;
  const records = tableRecords(bytes, faceOffset);
  if (!records) return null;
  const headerSize = 12 + records.length * 16;
  let payloadSize = 0;
  for (const record of records) payloadSize += align4(record.length);
  const out = new Uint8Array(headerSize + payloadSize);
  out.set(bytes.subarray(faceOffset, faceOffset + 12), 0);
  let newHeadOffset = -1;
  let cursor = headerSize;
  records.forEach((record, recordIndex) => {
    const entryOffset = 12 + recordIndex * 16;
    const sourceEntry = faceOffset + 12 + recordIndex * 16;
    out.set(bytes.subarray(sourceEntry, sourceEntry + 8), entryOffset); // tag + checksum
    const writeU32 = (offset: number, value: number): void => {
      out[offset] = (value >>> 24) & 0xff;
      out[offset + 1] = (value >>> 16) & 0xff;
      out[offset + 2] = (value >>> 8) & 0xff;
      out[offset + 3] = value & 0xff;
    };
    writeU32(entryOffset + 8, cursor);
    writeU32(entryOffset + 12, record.length);
    if (record.offset + record.length <= bytes.length) {
      out.set(bytes.subarray(record.offset, record.offset + record.length), cursor);
    }
    if (record.tag === "head") newHeadOffset = cursor;
    cursor += align4(record.length);
  });
  if (newHeadOffset >= 0 && newHeadOffset + 12 <= out.length) {
    out[newHeadOffset + 8] = 0;
    out[newHeadOffset + 9] = 0;
    out[newHeadOffset + 10] = 0;
    out[newHeadOffset + 11] = 0;
    const sum = sumUint32(out, out.length);
    const adjustment = (0xb1b0afba - sum) >>> 0;
    out[newHeadOffset + 8] = (adjustment >>> 24) & 0xff;
    out[newHeadOffset + 9] = (adjustment >>> 16) & 0xff;
    out[newHeadOffset + 10] = (adjustment >>> 8) & 0xff;
    out[newHeadOffset + 11] = adjustment & 0xff;
  }
  return out;
}
