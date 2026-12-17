/**
 * PPTX 导出的浏览器侧接线：文档真源、2x 整页渲染、保存 IPC、toast 与日志。
 * 纯流程与 OOXML 打包在 pptx-export.ts（可在 Node 下用假依赖单测）。
 */
import type { NodeId } from "@sqraft/core";
import { ensureAssetDecoded, imageFor } from "../assets";
import { exportFileName } from "../export-name";
import { fileState } from "../file-session";
import { t } from "../i18n";
import { ensureLinkedImage, linkedImage } from "../linked-images";
import { logInfo, logWarn } from "../log";
import { docStore, ui } from "../store";
import { showToast } from "../toast";
import { renderPng } from "./export-image";
import {
  PPTX_SCALE,
  runPptxExport,
  type PptxExportFailure,
  type PptxRatio,
} from "./pptx-export";

export interface ExportPptxOptions {
  /** 本次导出顺序（页面 id） */
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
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

/**
 * 从「文件 → 导出为 → PPTX…」对话框调用：渲染选中页面、生成 PPTX 并保存。
 * 成功 / 取消 / 失败自己 toast；返回状态给对话框决定关闭还是留在原地。
 */
export async function exportPptx(options: ExportPptxOptions): Promise<"ok" | "canceled" | "error"> {
  const started = Date.now();
  const doc = docStore.doc;
  try {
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
      logInfo("export/pptx canceled", { pages: result.pages, ms: Date.now() - started });
      return "canceled";
    }

    const detail = failureText(result.failure);
    logWarn("export/pptx failed", {
      ...failureLogFields(result.failure),
      pages: result.pages,
      ms: Date.now() - started,
    });
    // 保存失败的消息来自主进程，本身已经是完整文案，不再套一层前缀
    showToast(
      result.failure.code === "save" ? detail : t("pptxExport.failed", { detail }),
      "error",
    );
    return "error";
  } catch (error) {
    logWarn("export/pptx unexpected", { error: String(error), ms: Date.now() - started });
    showToast(t("pptxExport.failed", { detail: String(error) }), "error");
    return "error";
  }
}
