/**
 * 内置图标库（Lucide，ISC）：目录数据由 `scripts/build-icon-catalog.mjs` 生成。
 *
 * 目录只在打开图标面板（或第一次调用 MCP 图标工具）时按需加载，不进首屏包。
 * 图标几何是 SVG `d` 字符串，插入时用画布同一套 `parsePathData` 解析，
 * 因此文件里存的始终是可编辑矢量，不依赖库版本。
 */

export interface IconEntry {
  /** Lucide 名称（kebab-case，如 `arrow-left`） */
  name: string;
  /** 图标的每个元素各一条 SVG `d`，坐标系是 24×24 viewBox */
  paths: string[];
  /** Lucide 自带标签（英文），用于搜索 */
  tags: string[];
}

export interface IconCatalog {
  /** 生成来源，如 `lucide-static@1.87.0` */
  source: string;
  icons: IconEntry[];
}

let pending: Promise<IconCatalog> | null = null;

/** 加载目录（只读一次；失败不缓存，下次重试）。 */
export function loadIconCatalog(): Promise<IconCatalog> {
  pending ??= import("./catalog.json")
    .then((mod) => mod.default as unknown as IconCatalog)
    .catch((error: unknown) => {
      pending = null;
      throw error;
    });
  return pending;
}
