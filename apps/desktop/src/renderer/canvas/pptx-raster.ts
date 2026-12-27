/**
 * PPT 可编辑导出（R21）：把降级子树 / 蒙版对 / 页面背景渲染成透明 PNG 媒体。
 *
 * 只负责浏览器侧出图：调用方注入文档与图片解析入口；纯流程测试注入假渲染函数，
 * 这里不做规划与打包。
 */
import { subtreeWorldBounds, type DocState, type NodeId, type ThemeMode } from "@sqraft/core";
import type { ResolvedImage } from "@sqraft/render";
import { assetBytes, ensureAssetDecoded, imageFor } from "../assets";
import { linkedImage } from "../linked-images";
import { renderPng, type ExportRequest } from "./export-image";
import type { PptxMediaFile } from "./pptx-native-xml";
import type { PptxRasterOp } from "./pptx-editable-plan";
import { PPTX_SCALE } from "./pptx-export";

export interface PptxRasterContext {
  doc: DocState;
  theme?: ThemeMode | null;
  resolveImage: ExportRequest["resolveImage"];
  resolveLinkedImage?: ExportRequest["resolveLinkedImage"];
}

/** data URL（base64）→ PNG 媒体文件。 */
export function mediaFromDataUrl(dataUrl: string): PptxMediaFile | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  try {
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    if (bytes.length === 0) return null;
    return { bytes, ext: "png" };
  } catch {
    return null;
  }
}

function drawableOfImage(image: ResolvedImage): CanvasImageSource | null {
  const source = image.source;
  if (source instanceof HTMLCanvasElement || source instanceof HTMLImageElement || source instanceof ImageBitmap) {
    return source;
  }
  return null;
}

/** 任意已解码图片 → PNG 媒体（链接图 / WebP / SVG 等没有原始 PNG 字节时用）。 */
function mediaFromResolved(image: ResolvedImage | null): PptxMediaFile | null {
  if (!image) return null;
  const source = drawableOfImage(image);
  if (!source) return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  canvas.width = Math.max(1, Math.round(image.width));
  canvas.height = Math.max(1, Math.round(image.height));
  try {
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return mediaFromDataUrl(canvas.toDataURL("image/png"));
  } catch {
    return null;
  }
}

function pngCanvasFromUrl(dataUrl: string, width: number, height: number): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas);
    };
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

/** 渲染降级子树；蒙版对（maskId + targetId）先在目标位图上做 destination-in 合成。 */
export async function renderFallbackMedia(ctx: PptxRasterContext, op: PptxRasterOp): Promise<PptxMediaFile | null> {
  const { doc, theme, resolveImage, resolveLinkedImage } = ctx;
  if (op.maskId && op.targetId) {
    const targetBounds = subtreeWorldBounds(doc, op.targetId);
    const maskBounds = subtreeWorldBounds(doc, op.maskId);
    if (!targetBounds || !maskBounds) return null;
    const targetUrl = renderPng(doc, {
      nodeIds: [op.targetId],
      scale: PPTX_SCALE,
      theme,
      resolveImage,
      resolveLinkedImage,
    });
    const maskUrl = renderPng(doc, {
      nodeIds: [op.maskId],
      scale: PPTX_SCALE,
      theme,
      resolveImage,
      resolveLinkedImage,
    });
    if (!targetUrl || !maskUrl) return null;
    const targetWidth = Math.max(1, Math.round(targetBounds.width * PPTX_SCALE));
    const targetHeight = Math.max(1, Math.round(targetBounds.height * PPTX_SCALE));
    const [targetCanvas, maskCanvas] = await Promise.all([
      pngCanvasFromUrl(targetUrl, targetWidth, targetHeight),
      pngCanvasFromUrl(maskUrl, Math.max(1, Math.round(maskBounds.width * PPTX_SCALE)), Math.max(1, Math.round(maskBounds.height * PPTX_SCALE))),
    ]);
    if (!targetCanvas || !maskCanvas) return null;
    const out = document.createElement("canvas");
    out.width = targetCanvas.width;
    out.height = targetCanvas.height;
    const outCtx = out.getContext("2d");
    if (!outCtx) return null;
    outCtx.drawImage(targetCanvas, 0, 0);
    outCtx.globalCompositeOperation = "destination-in";
    outCtx.drawImage(
      maskCanvas,
      (maskBounds.x - targetBounds.x) * PPTX_SCALE,
      (maskBounds.y - targetBounds.y) * PPTX_SCALE,
    );
    outCtx.globalCompositeOperation = "source-over";
    return mediaFromDataUrl(out.toDataURL("image/png"));
  }

  const url = renderPng(doc, {
    nodeIds: [op.nodeId],
    scale: PPTX_SCALE,
    theme,
    resolveImage,
    resolveLinkedImage,
  });
  if (!url) return null;
  return mediaFromDataUrl(url);
}

/** 渲染页面背景（填充 + 页面背景图），不含子节点；白底不透明 PNG。 */
export function renderPageBackgroundMedia(ctx: PptxRasterContext, pageId: NodeId): PptxMediaFile | null {
  const page = ctx.doc.nodes[pageId];
  if (!page || page.type !== "page") return null;
  // 清空子节点后复用页面渲染：背景色 / 角向菱形渐变 / 背景图 fit 都由画布管线负责
  const doc: DocState = {
    ...ctx.doc,
    nodes: { ...ctx.doc.nodes, [pageId]: { ...page, children: [] } },
  };
  const url = renderPng(doc, {
    pageId,
    scale: PPTX_SCALE,
    background: "#ffffff",
    theme: ctx.theme,
    resolveImage: ctx.resolveImage,
    resolveLinkedImage: ctx.resolveLinkedImage,
  });
  if (!url) return null;
  return mediaFromDataUrl(url);
}

/** 链接图失败 / 资源缺失时把该节点按画布占位规则渲染成图片。 */
export function renderPlaceholderMedia(ctx: PptxRasterContext, nodeId: NodeId): PptxMediaFile | null {
  const url = renderPng(ctx.doc, {
    nodeIds: [nodeId],
    scale: PPTX_SCALE,
    theme: ctx.theme,
    resolveImage: ctx.resolveImage,
    resolveLinkedImage: () => null,
  });
  if (!url) return null;
  return mediaFromDataUrl(url);
}

const MIME_EXT: Record<string, PptxMediaFile["ext"]> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
};

/** 嵌入图资源 → 媒体文件：PNG / JPEG / GIF 用原字节，其它格式解码后转 PNG。 */
export async function mediaFromAsset(assetId: string): Promise<PptxMediaFile | null> {
  const asset = assetBytes(assetId);
  if (!asset) return null;
  const direct = MIME_EXT[asset.mime];
  if (direct) return { bytes: asset.bytes, ext: direct };
  const resolved = imageFor(assetId) ?? (await ensureAssetDecoded(assetId));
  return mediaFromResolved(resolved);
}

/** 链接图 → PNG 媒体（已缓存解码结果）。 */
export function mediaFromLinkedUrl(url: string): PptxMediaFile | null {
  return mediaFromResolved(linkedImage(url));
}
