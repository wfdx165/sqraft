import { describe, expect, it } from "vitest";
import { validateVector, vectorBounds } from "@sqraft/core";
import { loadIconCatalog, type IconEntry } from "./catalog";
import { iconVector } from "./convert";

const catalog = await loadIconCatalog();

function entry(name: string): IconEntry {
  const icon = catalog.icons.find((item) => item.name === name);
  if (!icon) throw new Error(`missing icon: ${name}`);
  return icon;
}

describe("内置图标目录", () => {
  it("来源固定、名字唯一", () => {
    expect(catalog.source).toMatch(/^lucide-static@\d+\.\d+\.\d+$/);
    const names = new Set(catalog.icons.map((icon) => icon.name));
    expect(names.size).toBe(catalog.icons.length);
    expect(catalog.icons.length).toBeGreaterThan(2000);
    for (const icon of catalog.icons) expect(icon.paths.length, icon.name).toBeGreaterThan(0);
  });

  it("每个图标都能转成合法矢量，且落在 24 的 viewBox 附近", () => {
    for (const icon of catalog.icons) {
      const vector = iconVector(icon);
      expect(() => validateVector(vector), icon.name).not.toThrow();
      const bounds = vectorBounds(vector);
      // Lucide 的元素都在 0–24 里；留 1px 余量，超出说明转换写错了
      expect(bounds.x, icon.name).toBeGreaterThanOrEqual(-1);
      expect(bounds.y, icon.name).toBeGreaterThanOrEqual(-1);
      expect(bounds.x + bounds.width, icon.name).toBeLessThanOrEqual(25);
      expect(bounds.y + bounds.height, icon.name).toBeLessThanOrEqual(25);
    }
  });

  it("圆、矩形、线段、折线都转成了可解析的路径", () => {
    // 圆
    expect(iconVector(entry("search")).contours.length).toBeGreaterThanOrEqual(2);
    // 纯线段（开放轮廓）
    const minus = iconVector(entry("minus"));
    expect(minus.contours).toHaveLength(1);
    expect(minus.contours[0]!.closed).toBe(false);
    // 圆角矩形 + 圆点
    expect(iconVector(entry("image")).contours.length).toBeGreaterThanOrEqual(1);
  });

  it("缩放按比例作用到锚点和手柄", () => {
    const half = iconVector(entry("search"), 0.5);
    const full = iconVector(entry("search"));
    expect(vectorBounds(half).width).toBeCloseTo(vectorBounds(full).width / 2, 5);
  });
});
