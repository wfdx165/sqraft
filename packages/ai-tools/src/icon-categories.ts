/**
 * 图标分类的唯一真源：MCP 工具的 enum、参数校验与渲染层分类共用。
 * 分类的判定规则（名字/标签关键词）在渲染层 `icon-library/categories.ts`，
 * 这里只定义 id 列表与类型。
 */
export const ICON_CATEGORY_IDS = [
  "navigation",
  "actions",
  "media",
  "files",
  "communication",
  "people",
  "devices",
  "time",
  "nature",
  "commerce",
  "layout",
  "status",
  "other",
] as const;

export type IconCategoryId = (typeof ICON_CATEGORY_IDS)[number];
