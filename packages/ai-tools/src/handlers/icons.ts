/**
 * 内置图标库（Lucide）的 MCP 工具：搜索与插入。
 *
 * 目录与界面共用一份（由宿主注入 `searchIcons` / `insertIcon`），工具层只做参数
 * 校验与可执行文案；一次 insert 调用由执行器包成一个撤销步。
 */
import { firstPageId, type NodeId } from "@sqraft/core";
import { ICON_CATEGORY_IDS } from "../icon-categories";
import type { Handler } from "../types";

/** `search_icons` */
export const handleSearchIcons: Handler = async (ctx, args) => {
  if (!ctx.host?.searchIcons) throw new Error("current host does not support the icon library");
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) throw new Error("query must not be empty");
  const limitArg = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.round(args.limit) : 40;
  const limit = Math.min(100, Math.max(1, limitArg));
  const category = typeof args.category === "string" ? args.category : undefined;
  if (category && !(ICON_CATEGORY_IDS as readonly string[]).includes(category)) {
    throw new Error(`category must be one of: ${ICON_CATEGORY_IDS.join(", ")}`);
  }
  const result = await ctx.host.searchIcons({ query, limit, category });
  return JSON.stringify({
    ok: true,
    library: result.library,
    total: result.total,
    icons: result.icons.map((icon) => ({
      name: icon.name,
      ...(icon.tags.length ? { tags: icon.tags.slice(0, 6) } : {}),
    })),
    ...(result.icons.length === 0 ? { hint: "no match; try a shorter English keyword such as 'arrow', 'search', 'user'" } : {}),
  });
};

/** `insert_icon` */
export const handleInsertIcon: Handler = async (ctx, args) => {
  if (!ctx.host?.insertIcon) throw new Error("current host does not support the icon library");
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) throw new Error("name must not be empty");
  const sizeArg = typeof args.size === "number" && Number.isFinite(args.size) ? Math.round(args.size) : 24;
  if (sizeArg < 8 || sizeArg > 256) throw new Error("size must be between 8 and 256");

  const parentId = typeof args.parentId === "string" && args.parentId ? (args.parentId as NodeId) : undefined;
  const pageId =
    (typeof args.pageId === "string" && args.pageId ? (args.pageId as NodeId) : undefined) ??
    ctx.getActivePageId?.() ??
    firstPageId(ctx.store.doc) ??
    undefined;
  if (!pageId) throw new Error("there is no page to insert the icon into; create a page first");

  const x = typeof args.x === "number" && Number.isFinite(args.x) ? args.x : undefined;
  const y = typeof args.y === "number" && Number.isFinite(args.y) ? args.y : undefined;

  const result = await ctx.host.insertIcon({ name, size: sizeArg, pageId, parentId, x, y });
  if (!result.ok) {
    throw new Error(
      `unknown icon "${name}"; call search_icons first to get a valid Lucide name (for example "search" or "arrow-left")`,
    );
  }
  return JSON.stringify({
    ok: true,
    frameId: result.frameId,
    name,
    width: result.width,
    height: result.height,
  });
};
