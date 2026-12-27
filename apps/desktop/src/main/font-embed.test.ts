import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { toEotFonts } from "./font-embed";

function geistWoff2(): Uint8Array {
  const file = path.resolve(__dirname, "../../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2");
  return new Uint8Array(fs.readFileSync(file));
}

describe("字体嵌入转换（fonteditor-core）", () => {
  it("WOFF2 → EOT（fntdata）：输出 EOT 魔数且非空", async () => {
    const bytes = geistWoff2();
    const result = await toEotFonts({
      items: [{ family: "Geist Variable", weight: 400, italic: false, bytes }],
    });
    expect(result.results).toHaveLength(1);
    const item = result.results[0]!;
    expect(item.ok).toBe(true);
    expect(item.family).toBe("Geist Variable");
    expect(item.fntdata && item.fntdata.length).toBeGreaterThan(1000);
    expect(item.fntdata![34]).toBe(0x4c);
    expect(item.fntdata![35]).toBe(0x50);
  });

  it("已转换的 EOT 原样返回；坏字节单项失败不拖累其它项", async () => {
    const bytes = geistWoff2();
    const first = await toEotFonts({
      items: [{ family: "Geist Variable", weight: 400, italic: false, bytes }],
    });
    const eot = first.results[0]!.fntdata!;
    const second = await toEotFonts({
      items: [
        { family: "Geist Variable", weight: 400, italic: false, bytes: eot },
        { family: "Bad Font", weight: 400, italic: false, bytes: new Uint8Array([1, 2, 3, 4]) },
      ],
    });
    expect(second.results[0]?.ok).toBe(true);
    expect(second.results[0]?.fntdata).toEqual(eot);
    expect(second.results[1]?.ok).toBe(false);
    expect(second.results[1]?.reason).toBeTruthy();
  });

  it("请求项超过 64 个时截断", async () => {
    const result = await toEotFonts({
      items: Array.from({ length: 70 }, () => ({
        family: "Bad",
        weight: 400,
        italic: false,
        bytes: new Uint8Array([0, 0, 0, 0]),
      })),
    });
    expect(result.results).toHaveLength(64);
  });
});
