import { describe, expect, it } from "vitest";
import { ICON_CATEGORY_IDS } from "@sqraft/ai-tools";
import { ICON_ALIASES } from "./aliases";
import { loadIconCatalog } from "./catalog";
import { ICON_CATEGORY_RULES, categoriesOf } from "./categories";
import { searchIcons } from "./search";

const catalog = await loadIconCatalog();

describe("图标搜索", () => {
  it("英文名精确命中排第一", () => {
    expect(searchIcons(catalog.icons, "search")[0]?.name).toBe("search");
    expect(searchIcons(catalog.icons, "arrow-left")[0]?.name).toBe("arrow-left");
  });

  it("前缀命中一批同族图标", () => {
    const names = searchIcons(catalog.icons, "arrow").map((icon) => icon.name);
    expect(names.length).toBeGreaterThan(20);
    expect(names.every((name) => name.includes("arrow") || catalog.icons.find((i) => i.name === name)?.tags.some((t) => t.includes("arrow")))).toBe(true);
  });

  it("中文别名命中，并按别名表里的先后排序", () => {
    expect(searchIcons(catalog.icons, "设置")[0]?.name).toBe("settings");
    expect(searchIcons(catalog.icons, "搜索")[0]?.name).toBe("search");
    expect(searchIcons(catalog.icons, "返回")[0]?.name).toBe("arrow-left");
    expect(searchIcons(catalog.icons, "用户")[0]?.name).toBe("user");
  });

  it("多关键词按 AND 处理", () => {
    expect(searchIcons(catalog.icons, "arrow left")[0]?.name).toBe("arrow-left");
    expect(searchIcons(catalog.icons, "arrow 不存在")).toHaveLength(0);
  });

  it("英文标签也能命中", () => {
    const names = searchIcons(catalog.icons, "magnifier").map((icon) => icon.name);
    expect(names).toContain("search");
  });

  it("空查询不返回任何图标", () => {
    expect(searchIcons(catalog.icons, "   ")).toHaveLength(0);
  });
});

describe("中文别名表", () => {
  it("每个目标图标都存在", () => {
    const names = new Set(catalog.icons.map((icon) => icon.name));
    const missing: string[] = [];
    for (const [term, targets] of Object.entries(ICON_ALIASES)) {
      for (const target of targets) if (!names.has(target)) missing.push(`${term} → ${target}`);
    }
    expect(missing).toEqual([]);
  });
});

describe("图标分类", () => {
  it("每个图标至少有一个分类", () => {
    for (const icon of catalog.icons) expect(categoriesOf(icon.name, icon.tags).length).toBeGreaterThan(0);
  });

  it("常见图标落在预期分类", () => {
    const find = (name: string) => catalog.icons.find((icon) => icon.name === name)!;
    expect(categoriesOf("shopping-cart", find("shopping-cart").tags)).toContain("commerce");
    expect(categoriesOf("file-text", find("file-text").tags)).toContain("files");
    expect(categoriesOf("wifi", find("wifi").tags)).toContain("devices");
    expect(categoriesOf("clock", find("clock").tags)).toContain("time");
  });

  it("分类 id 与 MCP 的共享清单一致", () => {
    expect(new Set(ICON_CATEGORY_IDS).size).toBe(ICON_CATEGORY_IDS.length);
    for (const rule of ICON_CATEGORY_RULES) expect(ICON_CATEGORY_IDS).toContain(rule.id);
  });
});
