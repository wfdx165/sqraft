/**
 * PPTX 导出的浏览器侧接线：
 * - `image` 模式 = R20 整页 2x PNG（原路径不变）；
 * - `editable` 模式 = R21 原生映射 + 整棵子树栅格降级（规划 / 媒体 / 字体嵌入）。
 * 纯流程与 OOXML 打包在 pptx-export.ts / pptx-editable-flow.ts / pptx-native-xml.ts。
 */
import type { NodeId } from "@sqraft/core";
import { ensureAssetDecoded, imageFor } from "../assets";
import { exportFileName } from "../export-name";
import { fileState } from "../file-session";
import { t } from "../i18n";
import { ensureLinkedImage, linkedImage } from "../linked-images";
import { logInfo, logWarn } from "../log";
import { docStore, ui } from "../store";
import { measureText } from "../text-metrics";
import { showToast } from "../toast";
import { renderPng } from "./export-image";
import { runEditablePptxExport, type PptxEditableFlowResult } from "./pptx-editable-flow";
import {
  prepareEmbeddedFonts,
} from "./pptx-fonts";
import { buildEditablePptx } from "./pptx-native-xml";
import {
  mediaFromAsset,
  mediaFromLinkedUrl,
  renderFallbackMedia,
  renderPageBackgroundMedia,
  renderPlaceholderMedia,
} from "./pptx-raster";
import {
  PPTX_SCALE,
  runPptxExport,
  type PptxExportFailure,
  type PptxRatio,
} from "./pptx-export";

export type PptxExportMode = "editable" | "image";

export interface ExportPptxOptions {
  /** 本次导出顺序（页面 id） */
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
  /** 导出方式：可编辑（默认）/ 高保真图片（R20 原样） */
  mode?: PptxExportMode;
  /** 仅可编辑模式有效：尝试嵌入字体（默认关闭） */
  embedFonts?: boolean;
  onProgress?: (current: number, total: number) => void;
}

function failureText(failure: PptxExportFailure): string {
  switch (failure.code) {
    case "no-pages":
      return t("pptxExport.err.noPages");
    case "missing-page":
      return t("pptxExport.err.missingPage");
    case "too-large":
      return t("pptxExport.err.tooLarge", { page: failure.page });
    case "render-failed":
      return t("pptxExport.err.renderFailed", { page: failure.page });
    case "follow-unavailable":
      return t("pptxExport.err.followUnavailable");
    case "build-failed":
      return t("pptxExport.err.buildFailed", { detail: failure.detail });
    case "save":
      return failure.message || t("pptxExport.err.generic");
  }
}

function failureLogFields(failure: PptxExportFailure): Record<string, string | number> {
  if ("page" in failure) return { code: failure.code, page: failure.page };
  if (failure.code === "build-failed") return { code: failure.code, detail: failure.detail };
  if (failure.code === "save") return { code: failure.code, detail: failure.message };
  return { code: failure.code };
}

function editableSuccessToast(result: Extract<PptxEditableFlowResult, { status: "ok" }>): string {
  const raster = result.rasterCount;
  const fonts = result.fontFallbackFamilies.length;
  if (raster > 0 || fonts > 0) {
    return result.linkedFailed > 0
      ? t("pptxExport.exportedEditableLinked", {
          name: result.name,
          raster,
          fonts,
          count: result.linkedFailed,
        })
      : t("pptxExport.exportedEditable", { name: result.name, raster, fonts });
  }
  return result.linkedFailed > 0
    ? t("pptxExport.linkedFailed", { name: result.name, count: result.linkedFailed })
    : t("pptxExport.exported", { name: result.name });
}

async function exportImageMode(
  options: ExportPptxOptions,
  doc: typeof docStore.doc,
  started: number,
): Promise<"ok" | "canceled" | "error"> {
  const result = await runPptxExport({
    doc,
    pageIds: options.pageIds,
    ratio: options.ratio,
    suggestedName: exportFileName(fileState.name, "", "pptx"),
    waitFonts: async () => {
      if (document.fonts?.ready) await document.fonts.ready;
    },
    ensureAsset: (assetId) => ensureAssetDecoded(assetId),
    ensureLinked: (url) => ensureLinkedImage(url),
    renderPage: async (pageId) =>
      renderPng(doc, {
        pageId,
        scale: PPTX_SCALE,
        // 透明页合成白底：PPTX 里的页面位图不含透明通道
        background: "#ffffff",
        theme: ui.theme,
        resolveImage: (assetId) => imageFor(assetId),
        resolveLinkedImage: (url) => linkedImage(url),
      }),
    save: (request) => window.sqraft.file.exportFile(request),
    onProgress: options.onProgress,
  });

  if (result.status === "ok") {
    logInfo("export/pptx ok", {
      mode: "image",
      pages: result.pages,
      bytes: result.bytes,
      linkedFailed: result.linkedFailed,
      ratio: options.ratio,
      ms: Date.now() - started,
    });
    showToast(
      result.linkedFailed > 0
        ? t("pptxExport.linkedFailed", { name: result.name, count: result.linkedFailed })
        : t("pptxExport.exported", { name: result.name }),
      "info",
    );
    return "ok";
  }

  if (result.status === "canceled") {
    logInfo("export/pptx canceled", { mode: "image", pages: result.pages, ms: Date.now() - started });
    return "canceled";
  }

  const detail = failureText(result.failure);
  logWarn("export/pptx failed", {
    ...failureLogFields(result.failure),
    mode: "image",
    pages: result.pages,
    ms: Date.now() - started,
  });
  // 保存失败的消息来自主进程，本身已经是完整文案，不再套一层前缀
  showToast(result.failure.code === "save" ? detail : t("pptxExport.failed", { detail }), "error");
  return "error";
}

async function exportEditableMode(
  options: ExportPptxOptions,
  doc: typeof docStore.doc,
  started: number,
): Promise<"ok" | "canceled" | "error"> {
  const embedFonts = options.embedFonts === true;
  const rasterCtx = {
    doc,
    theme: ui.theme,
    resolveImage: (assetId: string) => imageFor(assetId),
    resolveLinkedImage: (url: string) => linkedImage(url),
  };
  const result = await runEditablePptxExport({
    doc,
    pageIds: options.pageIds,
    ratio: options.ratio,
    theme: ui.theme,
    embedFonts,
    measure: measureText,
    suggestedName: exportFileName(fileState.name, "", "pptx"),
    waitFonts: async () => {
      if (document.fonts?.ready) await document.fonts.ready;
    },
    ensureAsset: (assetId) => ensureAssetDecoded(assetId),
    ensureLinked: (url) => ensureLinkedImage(url),
    readAssetMedia: (assetId) => mediaFromAsset(assetId),
    resolveLinkedMedia: async (url) => mediaFromLinkedUrl(url),
    renderPlaceholder: async (_pageId, op) => renderPlaceholderMedia(rasterCtx, op.nodeId),
    renderFallback: async (_pageId, op) => renderFallbackMedia(rasterCtx, op),
    renderBackground: async (pageId) => renderPageBackgroundMedia(rasterCtx, pageId),
    resolveFonts: embedFonts ? (plan) => prepareEmbeddedFonts(doc, plan) : undefined,
    build: buildEditablePptx,
    save: (request) => window.sqraft.file.exportFile(request),
    onProgress: options.onProgress,
  });

  if (result.status === "ok") {
    logInfo("export/pptx ok", {
      mode: "editable",
      pages: result.pages,
      bytes: result.bytes,
      linkedFailed: result.linkedFailed,
      nativeCount: result.nativeCount,
      rasterCount: result.rasterCount,
      fontFallback: result.fontFallbackFamilies.length,
      embeddedFonts: result.embeddedFamilies.length,
      embedFonts,
      ratio: options.ratio,
      ms: Date.now() - started,
    });
    showToast(editableSuccessToast(result), "info");
    return "ok";
  }

  if (result.status === "canceled") {
    logInfo("export/pptx canceled", { mode: "editable", pages: result.pages, ms: Date.now() - started });
    return "canceled";
  }

  const detail = failureText(result.failure);
  logWarn("export/pptx failed", {
    ...failureLogFields(result.failure),
    mode: "editable",
    pages: result.pages,
    ms: Date.now() - started,
  });
  showToast(result.failure.code === "save" ? detail : t("pptxExport.failed", { detail }), "error");
  return "error";
}

/**
 * 从「文件 → 导出为 → PPTX…」对话框调用：按导出方式生成 PPTX 并保存。
 * 成功 / 取消 / 失败自己 toast；返回状态给对话框决定关闭还是留在原地。
 */
export async function exportPptx(options: ExportPptxOptions): Promise<"ok" | "canceled" | "error"> {
  const started = Date.now();
  const doc = docStore.doc;
  const mode = options.mode ?? "editable";
  try {
    return mode === "image"
      ? await exportImageMode(options, doc, started)
      : await exportEditableMode(options, doc, started);
  } catch (error) {
    logWarn("export/pptx unexpected", { mode, error: String(error), ms: Date.now() - started });
    showToast(t("pptxExport.failed", { detail: String(error) }), "error");
    return "error";
  }
}
