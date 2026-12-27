import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findSystemFontInDirs } from "./system-fonts";

// 合成最小 sfnt（name + OS/2 + head + glyf），只供元信息扫描用
function buildFace(
  family: string,
  subfamily: string,
  weight: number,
  italic: boolean,
  extraFamilies: { languageId: number; family: string }[] = [],
): Uint8Array {
  const encode = (text: string): Uint8Array => {
    const out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      out[i * 2] = text.charCodeAt(i) >> 8;
      out[i * 2 + 1] = text.charCodeAt(i) & 0xff;
    }
    return out;
  };
  const names: { languageId: number; id: number; bytes: Uint8Array }[] = [
    { languageId: 0x0409, id: 1, bytes: encode(family) },
    { languageId: 0x0409, id: 2, bytes: encode(subfamily) },
  ];
  for (const extra of extraFamilies) {
    names.push({ languageId: extra.languageId, id: 1, bytes: encode(extra.family) });
  }
  const nameOut = new Uint8Array(6 + names.length * 12 + names.reduce((sum, item) => sum + item.bytes.length, 0));
  const nv = new DataView(nameOut.buffer);
  nv.setUint16(2, names.length);
  nv.setUint16(4, 6 + names.length * 12);
  let cursor = 6 + names.length * 12;
  names.forEach((item, index) => {
    const rec = 6 + index * 12;
    nv.setUint16(rec, 3);
    nv.setUint16(rec + 2, 1);
    nv.setUint16(rec + 4, item.languageId);
    nv.setUint16(rec + 6, item.id);
    nv.setUint16(rec + 8, item.bytes.length);
    nv.setUint16(rec + 10, cursor - (6 + names.length * 12));
    nameOut.set(item.bytes, cursor);
    cursor += item.bytes.length;
  });
  const os2 = new Uint8Array(96);
  const ov = new DataView(os2.buffer);
  ov.setUint16(4, weight);
  ov.setUint16(62, italic ? 1 : 0);
  const tables = [
    { tag: "OS/2", data: os2 },
    { tag: "head", data: new Uint8Array(54) },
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

describe("系统字体匹配", () => {
  it("按族名匹配，优先同斜体与最近字重", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sqraft-fonts-"));
    try {
      fs.writeFileSync(path.join(dir, "Acme-Regular.ttf"), buildFace("Acme UI", "Regular", 400, false));
      fs.writeFileSync(path.join(dir, "Acme-Bold.ttf"), buildFace("Acme UI", "Bold", 700, false));
      fs.writeFileSync(path.join(dir, "Acme-Italic.ttf"), buildFace("Acme UI", "Italic", 400, true));
      const regular = await findSystemFontInDirs({ family: "acme ui", weight: 400, italic: false }, [dir]);
      expect(regular).not.toBeNull();
      expect(regular!.format).toBe("ttf");
      const bold = await findSystemFontInDirs({ family: "Acme UI", weight: 700, italic: false }, [dir]);
      expect(bold!.bytes).toEqual(new Uint8Array(fs.readFileSync(path.join(dir, "Acme-Bold.ttf"))));
      const italic = await findSystemFontInDirs({ family: "Acme UI", weight: 400, italic: true }, [dir]);
      expect(italic!.bytes).toEqual(new Uint8Array(fs.readFileSync(path.join(dir, "Acme-Italic.ttf"))));
      expect(await findSystemFontInDirs({ family: "No Such Family", weight: 400, italic: false }, [dir])).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("字体集返回 faceIndex，按请求族名/字重挑对 face；支持本地化族名别名", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sqraft-fonts-"));
    try {
      const f1 = buildFace("Songti SC", "Regular", 400, false, [
        { languageId: 0x0404, family: "宋體-簡" },
        { languageId: 0x0804, family: "宋体-简" },
      ]);
      const f2 = buildFace("Songti SC", "Bold", 700, false, [
        { languageId: 0x0804, family: "宋体-简" },
      ]);
      const headerSize = 12 + 8;
      const total = headerSize + f1.length + f2.length;
      const ttc = new Uint8Array(total);
      const view = new DataView(ttc.buffer);
      ttc.set([0x74, 0x74, 0x63, 0x66], 0);
      view.setUint32(4, 0x00010000);
      view.setUint32(8, 2);
      view.setUint32(12, headerSize);
      view.setUint32(16, headerSize + f1.length);
      const rebase = (face: Uint8Array, delta: number): Uint8Array => {
        const copy = face.slice();
        const fv = new DataView(copy.buffer);
        const n = fv.getUint16(4);
        for (let i = 0; i < n; i += 1) {
          const rec = 12 + i * 16;
          fv.setUint32(rec + 8, fv.getUint32(rec + 8) + delta);
        }
        return copy;
      };
      ttc.set(rebase(f1, headerSize), headerSize);
      ttc.set(rebase(f2, headerSize + f1.length), headerSize + f1.length);
      fs.writeFileSync(path.join(dir, "Songti.ttc"), ttc);

      const bold = await findSystemFontInDirs({ family: "Songti SC", weight: 700, italic: false }, [dir]);
      expect(bold).not.toBeNull();
      expect(bold!.format).toBe("ttc");
      expect(bold!.faceIndex).toBe(1);
      const regular = await findSystemFontInDirs({ family: "songti sc", weight: 400, italic: false }, [dir]);
      expect(regular!.faceIndex).toBe(0);
      // 本地化族名别名也能命中
      const localized = await findSystemFontInDirs({ family: "宋体-简", weight: 700, italic: false }, [dir]);
      expect(localized!.faceIndex).toBe(1);
      expect(
        await findSystemFontInDirs({ family: "宋体-简", weight: 400, italic: false }, [dir]),
      ).not.toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("截断/损坏的字体文件不会抛错，被跳过", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sqraft-fonts-"));
    try {
      fs.writeFileSync(path.join(dir, "broken.ttf"), new Uint8Array([0, 1, 0, 0, 0, 20, 0, 0, 0, 0, 0, 0]));
      fs.writeFileSync(path.join(dir, "empty.otf"), new Uint8Array(4));
      const face = buildFace("Acme", "Regular", 400, false);
      fs.writeFileSync(path.join(dir, "Acme.ttf"), face);
      expect(await findSystemFontInDirs({ family: "Acme", weight: 400, italic: false }, [dir])).not.toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
