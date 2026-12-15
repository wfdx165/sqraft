// 工具名 → 处理函数；tools.ts 与这里要一起改。
import * as audit from "./audit";
import * as components from "./components";
import * as document from "./document";
import * as nodes from "./nodes";
import * as booleanOps from "./boolean";
import * as pageGroups from "./page-groups";
import * as pages from "./pages";
import * as read from "./read";
import * as tokens from "./tokens";
import * as view from "./view";
import * as icons from "./icons";
import type { Handler } from "../types";

/**
 * 只读工具白名单。写工具不再手工枚举：`MUTATING_TOOLS` 默认包含所有不在白名单里的
 * handler，新增写工具时自动被只读门拦住（fail-closed）。
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "app_state",
  "app_info",
  "read_document",
  "search_nodes",
  "get_selection",
  "list_interactions",
  "audit_props",
  "get_tokens",
  "inspect_layout",
  "export_as",
  "search_icons",
  "screenshot",
]);

export const handlers: Record<string, Handler> = {
  "app_state": document.handleAppState,
  "app_info": document.handleAppInfo,
  "read_document": read.handleReadDocument,
  "search_nodes": read.handleSearchNodes,
  "get_selection": read.handleGetSelection,
  "set_interaction": pages.handleSetInteraction,
  "remove_interaction": pages.handleRemoveInteraction,
  "list_interactions": pages.handleListInteractions,
  "audit_props": audit.handleAuditProps,
  "replace_props": audit.handleReplaceProps,
  "get_tokens": tokens.handleGetTokens,
  "define_token": tokens.handleDefineToken,
  "rename_token": tokens.handleRenameToken,
  "delete_token": tokens.handleDeleteToken,
  "create_page": pages.handleCreatePage,
  "create_page_group": pageGroups.handleCreatePageGroup,
  "update_page_group": pageGroups.handleUpdatePageGroup,
  "delete_page_group": pageGroups.handleDeletePageGroup,
  "assign_pages_to_group": pageGroups.handleAssignPagesToGroup,
  "create_node": nodes.handleCreateNode,
  "create_nodes": nodes.handleCreateNodes,
  "create_instance": components.handleCreateInstance,
  "create_component_set": components.handleCreateComponentSet,
  "add_variant": components.handleAddVariant,
  "define_property": components.handleDefineProperty,
  "set_instance_prop": components.handleSetInstanceProp,
  "fill_slot": components.handleFillSlot,
  "swap_instance": components.handleSwapInstance,
  "detach_instance": components.handleDetachInstance,
  "update_node": nodes.handleUpdateNode,
  "move_node": nodes.handleMoveNode,
  "delete_node": nodes.handleDeleteNode,
  "group_nodes": nodes.handleGroupNodes,
  "arrange_nodes": nodes.handleArrangeNodes,
  "duplicate_node": nodes.handleDuplicateNode,
  "boolean_op": booleanOps.handleBooleanOp,
  "convert_to_path": booleanOps.handleConvertToPath,
  "import_font": document.handleImportFont,
  "inspect_layout": read.handleInspectLayout,
  "export_as": view.handleExportAs,
  "import_svg": view.handleImportSvg,
  "search_icons": icons.handleSearchIcons,
  "insert_icon": icons.handleInsertIcon,
  "screenshot": view.handleScreenshot,
};

export const MUTATING_TOOLS: ReadonlySet<string> = new Set(
  Object.keys(handlers).filter((name) => !READ_ONLY_TOOLS.has(name)),
);
