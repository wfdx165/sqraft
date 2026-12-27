import { describe, expect, it } from "vitest";
import {
  extractFontFace,
  listFontFaces,
  parseFaceMetaFromTables,
  parseNameTable,
  sniffFontFormat,
  ttcFaceOffsets,
} from "./sfnt";

interface ExtraName {
  platformId: number;
  languageId: number;
  family?: string;
  subfamily?: string;
}

export function buildFace(
  family: string,
  subfamily: string,
  weight: number,
  italic: boolean,
  extras: ExtraName[] = [],
): Uint8Array {
  const encode = (text: string, platformId: number): Uint8Array => {
    if (platformId === 3 || platformId === 0) {
      const out = new Uint8Array(text.length * 2);
      for (let i = 0; i < text.length; i += 1) {
        out[i * 2] = text.charCodeAt(i) >> 8;
        out[i * 2 + 1] = text.charCodeAt(i) & 0xff;
      }
      return out;
    }
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
    return out;
  };
  const records: { platformId: number; languageId: number; id: number; bytes: Uint8Array }[] = [];
  const push = (platformId: number, languageId: number, id: number, text: string): void => {
    records.push({ platformId, languageId, id, bytes: encode(text, platformId) });
  };
  push(3, 0x0409, 1, family);
  push(3, 0x0409, 2, subfamily);
  for (const extra of extras) {
    if (extra.family) push(extra.platformId, extra.languageId, 1, extra.family);
    if (extra.subfamily) push(extra.platformId, extra.languageId, 2, extra.subfamily);
  }
  const stringOffset = 6 + records.length * 12;
  const total = stringOffset + records.reduce((sum, item) => sum + item.bytes.length, 0);
  const nameOut = new Uint8Array(total);
  const nv = new DataView(nameOut.buffer);
  nv.setUint16(0, 0);
  nv.setUint16(2, records.length);
  nv.setUint16(4, stringOffset);
  let cursor = stringOffset;
  records.forEach((item, index) => {
    const rec = 6 + index * 12;
    nv.setUint16(rec, item.platformId);
    nv.setUint16(rec + 2, 1);
    nv.setUint16(rec + 4, item.languageId);
    nv.setUint16(rec + 6, item.id);
    nv.setUint16(rec + 8, item.bytes.length);
    nv.setUint16(rec + 10, cursor - stringOffset);
    nameOut.set(item.bytes, cursor);
    cursor += item.bytes.length;
  });

  const os2 = new Uint8Array(96);
  const ov = new DataView(os2.buffer);
  ov.setUint16(4, weight);
  ov.setUint16(62, italic ? 1 : 0);
  const head = new Uint8Array(54);
  const tables = [
    { tag: "OS/2", data: os2 },
    { tag: "head", data: head },
    { tag: "name", data: nameOut },
    { tag: "glyf", data: new Uint8Array(8) },
  ];
  const headerSize = 12 + tables.length * 16;
  const payload = tables.reduce((sum, item) => sum + ((item.data.length + 3) & ~3), 0);
  const out = new Uint8Array(headerSize + payload);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  let offset = headerSize;
  tables.forEach((item, index) => {
    const rec = 12 + index * 16;
    for (let i = 0; i < 4; i += 1) out[rec + i] = item.tag.charCodeAt(i);
    view.setUint32(rec + 8, offset);
    view.setUint32(rec + 12, item.data.length);
    out.set(item.data, offset);
    offset += (item.data.length + 3) & ~3;
  });
  return out;
}

function rebaseFace(face: Uint8Array, delta: number): Uint8Array {
  const copy = face.slice();
  const view = new DataView(copy.buffer);
  const numTables = view.getUint16(4);
  for (let index = 0; index < numTables; index += 1) {
    const rec = 12 + index * 16;
    view.setUint32(rec + 8, view.getUint32(rec + 8) + delta);
  }
  return copy;
}

function buildTtc(faces: Uint8Array[]): Uint8Array {
  const headerSize = 12 + faces.length * 4;
  const total = headerSize + faces.reduce((sum, face) => sum + face.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66], 0); // ttcf
  view.setUint32(4, 0x00010000);
  view.setUint32(8, faces.length);
  let cursor = headerSize;
  faces.forEach((face, index) => {
    view.setUint32(12 + index * 4, cursor);
    out.set(rebaseFace(face, cursor), cursor);
    cursor += face.length;
  });
  return out;
}

describe("SFNT 字体工具", () => {
  it("按 magic 判断格式", () => {
    expect(sniffFontFormat(buildFace("Test", "Regular", 400, false))).toBe("ttf");
    expect(sniffFontFormat(buildTtc([buildFace("A", "Regular", 400, false)]))).toBe("ttc");
    expect(sniffFontFormat(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 0, 0, 0, 0]))).toBe("otf");
    expect(sniffFontFormat(new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0, 0, 0, 0]))).toBe("woff");
    expect(sniffFontFormat(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0]))).toBe("woff2");
    const eot = new Uint8Array(40);
    eot[34] = 0x4c;
    eot[35] = 0x50;
    expect(sniffFontFormat(eot)).toBe("eot");
    expect(sniffFontFormat(new Uint8Array([1, 2, 3, 4]))).toBe("unknown");
  });

  it("读单个字体与字体集的 face 元信息", () => {
    const face = buildFace("Acme Sans", "Bold Italic", 700, true);
    expect(listFontFaces(face)).toEqual([
      {
        index: 0,
        meta: {
          family: "Acme Sans",
          familyAliases: ["Acme Sans"],
          subfamily: "Bold Italic",
          weight: 700,
          italic: true,
        },
      },
    ]);
    const collection = buildTtc([
      buildFace("Acme Sans", "Regular", 400, false),
      buildFace("Acme Serif", "Italic", 500, true),
    ]);
    expect(ttcFaceOffsets(collection)).toHaveLength(2);
    expect(listFontFaces(collection)).toEqual([
      {
        index: 0,
        meta: {
          family: "Acme Sans",
          familyAliases: ["Acme Sans"],
          subfamily: "Regular",
          weight: 400,
          italic: false,
        },
      },
      {
        index: 1,
        meta: {
          family: "Acme Serif",
          familyAliases: ["Acme Serif"],
          subfamily: "Italic",
          weight: 500,
          italic: true,
        },
      },
    ]);
  });

  it("多语言 name 表：规范名取 Windows 英文（0x0409），本地化名保留为别名", () => {
    // 模拟真实 CJK 字体：本地化记录在英文记录之后
    const face = buildFace("Songti SC", "Regular", 400, false, [
      { platformId: 3, languageId: 0x0404, family: "宋體-簡" },
      { platformId: 3, languageId: 0x0804, family: "宋体-简" },
      { platformId: 1, languageId: 0, family: "Songti SC Mac" },
    ]);
    const meta = listFontFaces(face)![0]!.meta;
    expect(meta.family).toBe("Songti SC");
    expect(meta.familyAliases).toEqual(["Songti SC", "宋體-簡", "宋体-简", "Songti SC Mac"]);
    expect(meta.familyAliases.map((name) => name.toLowerCase())).toContain("宋体-简");

    // 只有本地化记录（无 Windows 英文）时仍能取到族名（构造一张只含 0x0804 的 name 表）
    const localFace = buildFace("临时", "Regular", 400, false, [
      { platformId: 3, languageId: 0x0804, family: "临时" },
    ]);
    expect(parseNameTable(new Uint8Array(0))).toBeNull();
    expect(parseFaceMetaFromTables({})).toBeNull();
    // 从完整 face 里截出 name 表再解析
    const lv = new DataView(localFace.buffer);
    let nameSlice: Uint8Array | undefined;
    for (let i = 0; i < lv.getUint16(4); i += 1) {
      const rec = 12 + i * 16;
      const tag = String.fromCharCode(localFace[rec]!, localFace[rec + 1]!, localFace[rec + 2]!, localFace[rec + 3]!);
      if (tag === "name") nameSlice = localFace.subarray(lv.getUint32(rec + 8), lv.getUint32(rec + 8) + lv.getUint32(rec + 12));
    }
    expect(parseFaceMetaFromTables({ name: nameSlice })).not.toBeNull();
    expect(listFontFaces(localFace)![0]!.meta.family).toBe("临时");
  });

  it("解析表切片与整文件读出的元信息一致；缺 OS/2 时用 head.macStyle 判斜体", () => {
    const face = buildFace("Acme", "Italic", 600, true);
    const view = new DataView(face.buffer);
    const tables = new Map<string, { offset: number; length: number }>();
    for (let i = 0; i < view.getUint16(4); i += 1) {
      const rec = 12 + i * 16;
      const tag = String.fromCharCode(face[rec]!, face[rec + 1]!, face[rec + 2]!, face[rec + 3]!);
      tables.set(tag, { offset: view.getUint32(rec + 8), length: view.getUint32(rec + 12) });
    }
    const slice = (tag: string): Uint8Array => {
      const item = tables.get(tag)!;
      return face.subarray(item.offset, item.offset + item.length);
    };
    const fromSlices = parseFaceMetaFromTables({ name: slice("name"), os2: slice("OS/2"), head: slice("head") });
    expect(fromSlices).toEqual(listFontFaces(face)![0]!.meta);

    const headItalic = new Uint8Array(54);
    new DataView(headItalic.buffer).setUint16(44, 0x0002);
    const noOs2 = parseFaceMetaFromTables({ name: slice("name"), head: headItalic });
    expect(noOs2?.italic).toBe(true);
    expect(noOs2?.weight).toBe(400);
  });

  it("从字体集拆出指定 face，元信息保真且重算 head.checkSumAdjustment", () => {
    const face1 = buildFace("Acme Sans", "Regular", 400, false);
    const face2 = buildFace("Acme Serif", "Bold", 700, false);
    const collection = buildTtc([face1, face2]);
    const extracted = extractFontFace(collection, 1);
    expect(extracted).not.toBeNull();
    expect(sniffFontFormat(extracted!)).toBe("ttf");
    expect(listFontFaces(extracted!)).toEqual([
      {
        index: 0,
        meta: {
          family: "Acme Serif",
          familyAliases: ["Acme Serif"],
          subfamily: "Bold",
          weight: 700,
          italic: false,
        },
      },
    ]);
    const view = new DataView(extracted!.buffer);
    const numTables = view.getUint16(4);
    let headOffset = -1;
    for (let i = 0; i < numTables; i += 1) {
      const rec = 12 + i * 16;
      const tag = String.fromCharCode(extracted![rec]!, extracted![rec + 1]!, extracted![rec + 2]!, extracted![rec + 3]!);
      if (tag === "head") headOffset = view.getUint32(rec + 8);
    }
    expect(headOffset).toBeGreaterThan(0);
    expect(view.getUint32(headOffset + 8)).not.toBe(0);
    expect(extractFontFace(collection, 5)).toBeNull();
    // 单字体拆包 = 原样副本
    expect(extractFontFace(face1, 0)).toEqual(face1);
    expect(extractFontFace(face1, 0)).not.toBe(face1);
  });
});
