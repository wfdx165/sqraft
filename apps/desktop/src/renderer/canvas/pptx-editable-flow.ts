/**
 * PPT 可编辑导出流程（R21）：可注入依赖，便于在 Node 下单测。
 *
 * 流程：校验页面 → 等字体 → 预载图片 → 规划 → 逐页渲染媒体（背景 / 原生图片 / 降级子树）
 * → 解析字体嵌入 → 生成 PPTX → 保存。任一页失败整份中止、不落盘。
 */
import {
  imageRefsOf,
} from "./image-assets";
import type { DocState, MeasureText, NodeId, ThemeMode } from "@sqraft/core";
import type { PptxExportFailure, PptxRatio, PptxSaveOutcome, SlideSize } from "./pptx-export";
import { MAX_PPTX_PIXELS, PPTX_SCALE, slideSizeOf } from "./pptx-export";
import {
  planPptxEditable,
  summarizePptxPlan,
  type PptxEditablePlan,
  type PptxFallbackEntry,
  type PptxImageOp,
  type PptxRasterOp,
} from "./pptx-editable-plan";
import {
  buildEditablePptx,
  type PptxEditableSlideInput,
  type PptxEmbeddedFontPart,
  type PptxMediaFile,
} from "./pptx-native-xml";

export interface PptxEditableFontResolution {
  fonts: PptxEmbeddedFontPart[];
  /** 嵌入失败 / 无法读取的字体族（并入字体回退清单） */
  failedFamilies: string[];
  /** 实际嵌入成功的字体族 */
  embeddedFamilies: string[];
  /** 实际生成的 fntdata 字节合计（预检体积与导出统计共用） */
  embeddedBytes: number;
}

export interface PptxEditableFlowDeps {
  doc: DocState;
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
  theme?: ThemeMode | null;
  embedFonts?: boolean;
  measure: MeasureText;
  suggestedName: string;
  waitFonts(): Promise<void>;
  ensureAsset(assetId: string): Promise<unknown>;
  ensureLinked(url: string): Promise<unknown | null>;
  readAssetMedia(assetId: string): Promise<PptxMediaFile | null>;
  resolveLinkedMedia(url: string): Promise<PptxMediaFile | null>;
  renderPlaceholder(pageId: NodeId, op: PptxImageOp): Promise<PptxMediaFile | null>;
  renderFallback(pageId: NodeId, op: PptxRasterOp): Promise<PptxMediaFile | null>;
  renderBackground(pageId: NodeId): Promise<PptxMediaFile | null>;
  resolveFonts?(plan: PptxEditablePlan): Promise<PptxEditableFontResolution>;
  build?(
    slides: readonly PptxEditableSlideInput[],
    slideSize: SlideSize,
    options: { fonts?: readonly PptxEmbeddedFontPart[] },
  ): Uint8Array;
  save(request: { suggestedName: string; bytes: Uint8Array; format: "pptx" }): Promise<PptxSaveOutcome>;
  onProgress?(current: number, total: number): void;
}

export interface PptxEditableFlowCounts {
  linkedFailed: number;
  pages: number;
  nativeCount: number;
  rasterCount: number;
  fallbackEntries: PptxFallbackEntry[];
  fontFallbackFamilies: string[];
  embeddedFamilies: string[];
}

export type PptxEditableFlowResult =
  | ({ status: "ok"; name: string; bytes: number } & PptxEditableFlowCounts)
  | ({ status: "canceled" } & PptxEditableFlowCounts)
  | ({ status: "error"; failure: PptxExportFailure } & PptxEditableFlowCounts);

function uniqueFamilies(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function emptyCounts(total: number): PptxEditableFlowCounts {
  return {
    linkedFailed: 0,
    pages: total,
    nativeCount: 0,
    rasterCount: 0,
    fallbackEntries: [],
    fontFallbackFamilies: [],
    embeddedFamilies: [],
  };
}

function validMedia(media: PptxMediaFile | null | undefined): media is PptxMediaFile {
  return Boolean(media && media.bytes && media.bytes.length > 0);
}

export async function runEditablePptxExport(deps: PptxEditableFlowDeps): Promise<PptxEditableFlowResult> {
  const total = deps.pageIds.length;
  if (total === 0) {
    return { status: "error", failure: { code: "no-pages" }, ...emptyCounts(0) };
  }

  const pages: { id: NodeId; size: { width: number; height: number } }[] = [];
  for (const id of deps.pageIds) {
    const node = deps.doc.nodes[id];
    if (!node || node.type !== "page") {
      return { status: "error", failure: { code: "missing-page" }, ...emptyCounts(total) };
    }
    pages.push({ id, size: { width: node.width, height: node.height } });
  }

  const slideSize = slideSizeOf(
    deps.ratio,
    pages.map((page) => page.size),
  );
  if (!slideSize) {
    return { status: "error", failure: { code: "follow-unavailable" }, ...emptyCounts(total) };
  }

  for (let index = 0; index < pages.length; index += 1) {
    const size = pages[index]!.size;
    const width = Math.max(1, Math.round(size.width * PPTX_SCALE));
    const height = Math.max(1, Math.round(size.height * PPTX_SCALE));
    if (!(size.width > 0) || !(size.height > 0)) {
      return { status: "error", failure: { code: "render-failed", page: index + 1 }, ...emptyCounts(total) };
    }
    if (width * height > MAX_PPTX_PIXELS) {
      return { status: "error", failure: { code: "too-large", page: index + 1 }, ...emptyCounts(total) };
    }
  }

  try {
    await deps.waitFonts();
  } catch {
    // 字体等待失败退回系统字体继续导出
  }

  // 预载嵌入图与链接图；链接图失败只计数，不阻断导出
  const assetIds = new Set<string>();
  const urls = new Set<string>();
  for (const page of pages) {
    const refs = imageRefsOf(deps.doc, { pageId: page.id });
    for (const id of refs.assetIds) assetIds.add(id);
    for (const url of refs.urls) urls.add(url);
  }
  await Promise.all([...assetIds].map((id) => deps.ensureAsset(id).catch(() => null)));
  const linkedResults = await Promise.all([...urls].map((url) => deps.ensureLinked(url).catch(() => null)));
  const linkedFailed = linkedResults.filter((result) => !result).length;

  let plan: PptxEditablePlan;
  try {
    plan = planPptxEditable({
      doc: deps.doc,
      pageIds: deps.pageIds,
      ratio: deps.ratio,
      theme: deps.theme,
      embedFonts: Boolean(deps.embedFonts),
      measure: deps.measure,
    });
  } catch (error) {
    return {
      status: "error",
      failure: { code: "build-failed", detail: error instanceof Error ? error.message : String(error) },
      ...emptyCounts(total),
      linkedFailed,
    };
  }

  const summary = summarizePptxPlan(plan);
  const baseCounts: PptxEditableFlowCounts = {
    linkedFailed,
    pages: total,
    nativeCount: summary.nativeCount,
    rasterCount: summary.rasterCount,
    fallbackEntries: summary.fallbackEntries,
    fontFallbackFamilies: [...summary.fontFallbackFamilies],
    embeddedFamilies: [],
  };

  const slides: PptxEditableSlideInput[] = [];
  for (let index = 0; index < plan.pages.length; index += 1) {
    const pagePlan = plan.pages[index]!;
    const pageNumber = index + 1;
    deps.onProgress?.(pageNumber, total);

    const byNode: Record<string, PptxMediaFile | undefined> = {};
    let background: PptxMediaFile | undefined;
    if (pagePlan.background.kind === "raster") {
      let media: PptxMediaFile | null = null;
      try {
        media = await deps.renderBackground(pagePlan.pageId);
      } catch {
        media = null;
      }
      if (!validMedia(media)) {
        return { status: "error", failure: { code: "render-failed", page: pageNumber }, ...baseCounts };
      }
      background = media;
    }

    for (const op of pagePlan.ops) {
      if (op.kind === "image") {
        let media: PptxMediaFile | null = null;
        if (op.assetId) {
          media = await Promise.resolve(deps.readAssetMedia(op.assetId)).catch(() => null);
        } else if (op.sourceUrl) {
          media = await Promise.resolve(deps.resolveLinkedMedia(op.sourceUrl)).catch(() => null);
        }
        if (!validMedia(media)) {
          // 链接图失败 / 资源缺失：按画布占位规则渲染成图片
          media = await deps.renderPlaceholder(pagePlan.pageId, op).catch(() => null);
        }
        if (!validMedia(media)) {
          return { status: "error", failure: { code: "render-failed", page: pageNumber }, ...baseCounts };
        }
        byNode[op.nodeId] = media;
        continue;
      }
      if (op.kind === "raster") {
        const media = await deps.renderFallback(pagePlan.pageId, op).catch(() => null);
        if (!validMedia(media)) {
          return { status: "error", failure: { code: "render-failed", page: pageNumber }, ...baseCounts };
        }
        byNode[op.nodeId] = media;
      }
    }

    slides.push({
      plan: pagePlan,
      media: {
        ...(background ? { background } : {}),
        byNode,
      },
    });
  }

  let fonts: PptxEmbeddedFontPart[] = [];
  let fontFallbackFamilies = [...summary.fontFallbackFamilies];
  let embeddedFamilies: string[] = [];
  if (deps.embedFonts) {
    const candidates = plan.fonts.toEmbed.map((font) => font.family);
    if (deps.resolveFonts) {
      try {
        const resolution = await deps.resolveFonts(plan);
        fonts = resolution.fonts;
        embeddedFamilies = uniqueFamilies(resolution.embeddedFamilies);
        fontFallbackFamilies = uniqueFamilies([...fontFallbackFamilies, ...resolution.failedFamilies]);
      } catch {
        fontFallbackFamilies = uniqueFamilies([...fontFallbackFamilies, ...candidates]);
      }
    } else {
      fontFallbackFamilies = uniqueFamilies([...fontFallbackFamilies, ...candidates]);
    }
  }
  const counts: PptxEditableFlowCounts = {
    ...baseCounts,
    fontFallbackFamilies,
    embeddedFamilies,
  };

  let bytes: Uint8Array;
  try {
    const builder = deps.build ?? buildEditablePptx;
    bytes = builder(slides, slideSize, { fonts });
  } catch (error) {
    return {
      status: "error",
      failure: { code: "build-failed", detail: error instanceof Error ? error.message : String(error) },
      ...counts,
    };
  }

  let outcome: PptxSaveOutcome;
  try {
    outcome = await deps.save({ suggestedName: deps.suggestedName, bytes, format: "pptx" });
  } catch (error) {
    return {
      status: "error",
      failure: { code: "save", message: error instanceof Error ? error.message : String(error) },
      ...counts,
    };
  }
  if (outcome.status === "canceled") return { status: "canceled", ...counts };
  if (outcome.status !== "ok") {
    return {
      status: "error",
      failure: { code: "save", message: outcome.message ?? "" },
      ...counts,
    };
  }
  return {
    status: "ok",
    name: outcome.name ?? deps.suggestedName,
    bytes: bytes.length,
    ...counts,
  };
}
