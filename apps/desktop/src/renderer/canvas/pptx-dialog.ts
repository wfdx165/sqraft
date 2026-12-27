/**
 * PPTX 导出对话框的纯逻辑（可在 Node 下单测）：
 * 页面列表快照、临时页序拖拽、勾选顺序、跟随页面选项的自动退回。
 * 不写文档：勾选与顺序都只活在对话框生命周期里。
 */
import type { DocState, MeasureText, NodeId, ThemeMode } from "@sqraft/core";
import { canFollowPages, type PageSize, type PptxRatio } from "./pptx-export";
import {
  planPptxEditable,
  summarizePptxPlan,
  type PptxEditablePlan,
  type PptxFallbackEntry,
  type PptxFontCandidate,
} from "./pptx-editable-plan";

export type PptxExportMode = "editable" | "image";

/** 对话框默认选项：每次打开恢复可编辑 + 不嵌入字体。 */
export function defaultPptxExportOptions(): { mode: PptxExportMode; embedFonts: boolean } {
  return { mode: "editable", embedFonts: false };
}

export interface PptxPreflightInput {
  doc: DocState;
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
  theme?: ThemeMode | null;
  embedFonts?: boolean;
  measure: MeasureText;
}

export interface PptxPreflightResult {
  /** 与导出共用同一规划结果；字体预检准备也基于它 */
  plan: PptxEditablePlan;
  nativeCount: number;
  rasterCount: number;
  fallbackEntries: PptxFallbackEntry[];
  /** 未嵌入时的字体回退清单；开启嵌入时以字体准备结果为准（见 mergePptxPreflightFonts） */
  fontFallbackFamilies: string[];
  toEmbed: PptxFontCandidate[];
}

/** 对话框里异步字体准备的状态（预检与导出共用缓存结果）。 */
export interface PptxFontPreparationState {
  status: "idle" | "checking" | "ready";
  key?: string;
  failedFamilies: string[];
  embeddedFamilies: string[];
  embeddedBytes: number;
}

export const IDLE_FONT_PREPARATION: PptxFontPreparationState = {
  status: "idle",
  failedFamilies: [],
  embeddedFamilies: [],
  embeddedBytes: 0,
};

export interface PptxPreflightFontView {
  checking: boolean;
  fontFallbackFamilies: string[];
  fontsToEmbed: string[];
  estimatedBytes: number;
}

/** 合并规划预检与异步字体准备结果，得到最终展示口径（与导出计数一致）。 */
export function mergePptxPreflightFonts(
  preflight: PptxPreflightResult | null,
  state: PptxFontPreparationState,
  embedFonts: boolean,
): PptxPreflightFontView {
  if (!preflight) {
    return { checking: false, fontFallbackFamilies: [], fontsToEmbed: [], estimatedBytes: 0 };
  }
  if (!embedFonts) {
    return {
      checking: false,
      fontFallbackFamilies: preflight.fontFallbackFamilies,
      fontsToEmbed: [],
      estimatedBytes: 0,
    };
  }
  if (state.status === "ready") {
    return {
      checking: false,
      fontFallbackFamilies: state.failedFamilies,
      fontsToEmbed: state.embeddedFamilies,
      estimatedBytes: state.embeddedBytes,
    };
  }
  const seen = new Set<string>();
  const fontsToEmbed: string[] = [];
  for (const font of preflight.toEmbed) {
    const key = font.family.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fontsToEmbed.push(font.family);
  }
  return {
    checking: state.status === "checking",
    fontFallbackFamilies: [],
    fontsToEmbed,
    estimatedBytes: 0,
  };
}

/** 对话框实时预检：与导出共用同一规划器 / 汇总；无页面或尺寸不可用时返回 null。 */
export function pptxPreflight(input: PptxPreflightInput): PptxPreflightResult | null {
  if (input.pageIds.length === 0) return null;
  let plan;
  try {
    plan = planPptxEditable({
      doc: input.doc,
      pageIds: input.pageIds,
      ratio: input.ratio,
      theme: input.theme,
      embedFonts: Boolean(input.embedFonts),
      measure: input.measure,
    });
  } catch {
    return null;
  }
  const summary = summarizePptxPlan(plan);
  return {
    plan,
    nativeCount: summary.nativeCount,
    rasterCount: summary.rasterCount,
    fallbackEntries: summary.fallbackEntries,
    fontFallbackFamilies: summary.fontFallbackFamilies,
    toEmbed: summary.toEmbed,
  };
}

/** 预估体积的显示格式（粗估，保留一位小数）。 */
export function formatPptxSize(bytes: number): string {
  if (!(bytes > 0)) return "0 KB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export interface PptxDialogPage extends PageSize {
  id: NodeId;
  name: string;
}

/** 按文档页面顺序取所有 page（跳过组件等其它根节点）。 */
export function pptxDialogPages(doc: DocState): PptxDialogPage[] {
  const out: PptxDialogPage[] = [];
  for (const id of doc.rootIds) {
    const node = doc.nodes[id];
    if (!node || node.type !== "page") continue;
    out.push({ id: node.id, name: node.name, width: node.width, height: node.height });
  }
  return out;
}

/**
 * 拖拽调整本次导出页序：把 fromId 放到 toId 所在的位置（向上拖插到目标前，向下拖插到目标后）。
 * 不修改入参。
 */
export function reorderPptxPages(order: readonly NodeId[], fromId: NodeId, toId: NodeId): NodeId[] {
  const next = [...order];
  if (fromId === toId) return next;
  const from = next.indexOf(fromId);
  const to = next.indexOf(toId);
  if (from < 0 || to < 0) return next;
  next.splice(from, 1);
  // from < to 时移除后目标左移一位，插到 to 正好落在目标之后；
  // from > to 时目标未移动，插到 to 正好落在目标之前。
  next.splice(to, 0, fromId);
  return next;
}

/** 对齐文档页面变化后的临时页序与勾选（删页移除、新页追加；变化前全选则新页也默认选中）。 */
export function reconcilePptxDialog(
  order: readonly NodeId[],
  selected: ReadonlySet<NodeId>,
  liveIds: readonly NodeId[],
): { order: NodeId[]; selected: Set<NodeId> } {
  const live = new Set(liveIds);
  const known = new Set(order);
  const allSelectedBefore = selected.size === order.length;
  const nextOrder = order.filter((id) => live.has(id));
  for (const id of liveIds) {
    if (!known.has(id)) nextOrder.push(id);
  }
  const nextSelected = new Set([...selected].filter((id) => live.has(id)));
  if (allSelectedBefore) {
    for (const id of liveIds) {
      if (!known.has(id)) nextSelected.add(id);
    }
  }
  return { order: nextOrder, selected: nextSelected };
}

/** 按当前顺序取勾选的页面 id（导出顺序）。 */
export function selectedPptxPageIds(order: readonly NodeId[], selected: ReadonlySet<NodeId>): NodeId[] {
  return order.filter((id) => selected.has(id));
}

/** 跟随页面要求所选页面尺寸一致；不满足时自动退回 16:9。 */
export function normalizePptxRatio(ratio: PptxRatio, selectedPages: readonly PageSize[]): PptxRatio {
  return ratio === "follow" && !canFollowPages(selectedPages) ? "16:9" : ratio;
}
