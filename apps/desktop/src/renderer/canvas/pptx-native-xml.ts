/**
 * PPT 原生可编辑导出（R21 / ADR-0055）：可编辑模式的 OOXML 构造器。
 *
 * 接收规划结果与已就绪的媒体字节，生成确定性的 `.pptx`。与 R20 的 `buildPptx`
 * （整页图片模式）并存，共用同一套最小包骨架与固定 ZIP 时间。
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import { EMU_PER_PX, PPTX_ZIP_MTIME, type SlideSize } from "./pptx-export";
import type {
  PptxEditablePlan,
  PptxFallbackReason,
  PptxGradientSpec,
  PptxImageOp,
  PptxOp,
  PptxPagePlan,
  PptxPaintSpec,
  PptxRasterOp,
  PptxRectEmu,
  PptxShadowSpec,
  PptxShapeOp,
  PptxTextOp,
} from "./pptx-editable-plan";

export interface PptxMediaFile {
  bytes: Uint8Array;
  ext: "png" | "jpeg" | "gif";
}

export interface PptxSlideMedia {
  /** 页面置底背景栅格图（背景图或角向 / 菱形渐变） */
  background?: PptxMediaFile;
  /** 按节点 id 取媒体：原生图片用节点图片字节，栅格降级用渲染出的透明 PNG（蒙版对键为目标 id） */
  byNode: Record<string, PptxMediaFile | undefined>;
}

export interface PptxEditableSlideInput {
  plan: PptxPagePlan;
  media?: PptxSlideMedia;
}

export interface PptxEmbeddedFontPart {
  family: string;
  regular?: Uint8Array;
  bold?: Uint8Array;
  italic?: Uint8Array;
  boldItalic?: Uint8Array;
}

export interface BuildEditablePptxOptions {
  fonts?: readonly PptxEmbeddedFontPart[];
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/* ---------- 颜色与 XML 转义 ---------- */

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function parseCssColor(value: string): Rgba {
  const raw = value.trim();
  const hex = (pair: string): number => parseInt(pair, 16) / 255;
  if (raw.startsWith("#")) {
    const digits = raw.slice(1);
    if (digits.length === 3 || digits.length === 4) {
      const parts = [...digits].map((ch) => hex(ch + ch));
      return { r: parts[0]!, g: parts[1]!, b: parts[2]!, a: digits.length === 4 ? parts[3]! : 1 };
    }
    if (digits.length === 6 || digits.length === 8) {
      return {
        r: hex(digits.slice(0, 2)),
        g: hex(digits.slice(2, 4)),
        b: hex(digits.slice(4, 6)),
        a: digits.length === 8 ? hex(digits.slice(6, 8)) : 1,
      };
    }
    return { r: 0, g: 0, b: 0, a: 1 };
  }
  const match = /^rgba?\(([^)]+)\)$/i.exec(raw);
  if (match) {
    const parts = match[1]!.split(/[,/\s]+/).filter(Boolean);
    if (parts.length >= 3) {
      const channel = (part: string): number =>
        clamp01(part.endsWith("%") ? Number.parseFloat(part) / 100 : Number.parseFloat(part) / 255);
      const alphaPart = parts[3];
      let alpha = 1;
      if (alphaPart !== undefined) {
        const parsed = alphaPart.endsWith("%") ? Number.parseFloat(alphaPart) / 100 : Number.parseFloat(alphaPart);
        alpha = Number.isFinite(parsed) ? clamp01(parsed) : 1;
      }
      const rgb = [channel(parts[0]!), channel(parts[1]!), channel(parts[2]!)];
      if (rgb.every((n) => Number.isFinite(n))) {
        return { r: rgb[0]!, g: rgb[1]!, b: rgb[2]!, a: alpha };
      }
    }
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

function hex2(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value * 255)))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

function colorXml(color: string, alphaMul = 1): string {
  const rgba = parseCssColor(color);
  const alpha = clamp01(rgba.a * alphaMul);
  const alphaXml = alpha < 0.9999 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : "";
  const value = `${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}`;
  return alphaXml ? `<a:srgbClr val="${value}">${alphaXml}</a:srgbClr>` : `<a:srgbClr val="${value}"/>`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/* ---------- 填充 / 描边 / 阴影 ---------- */

function angleDeg(dx: number, dy: number): number {
  if (dx === 0 && dy === 0) return 0;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

function gradientFillXml(gradient: PptxGradientSpec, alphaMul: number): string {
  const stops = gradient.stops.length >= 2
    ? gradient.stops
    : [
        { offset: 0, color: gradient.stops[0]?.color ?? "#000000" },
        { offset: 1, color: gradient.stops[0]?.color ?? "#000000" },
      ];
  const gsList = stops
    .map((stop) => {
      const pos = Math.round(clamp01(stop.offset) * 100000);
      return `<a:gs pos="${pos}">${colorXml(stop.color, alphaMul)}</a:gs>`;
    })
    .join("");
  let shade: string;
  if (gradient.type === "linear") {
    const dx = gradient.to.x - gradient.from.x;
    const dy = gradient.to.y - gradient.from.y;
    const ang = Math.round(angleDeg(dx, dy) * 60000);
    shade = `<a:lin ang="${ang}" scaled="1"/>`;
  } else {
    const centerX = clamp01(gradient.from.x);
    const centerY = clamp01(gradient.from.y);
    shade =
      `<a:path path="circle"><a:fillToRect l="${Math.round(centerX * 100000)}" t="${Math.round(centerY * 100000)}" r="${Math.round((1 - centerX) * 100000)}" b="${Math.round((1 - centerY) * 100000)}"/></a:path>`;
  }
  return `<a:gradFill rotWithShape="1"><a:gsLst>${gsList}</a:gsLst>${shade}</a:gradFill>`;
}

function fillXml(fill: PptxPaintSpec | null | undefined, alphaMul = 1): string {
  if (!fill) return "<a:noFill/>";
  if (fill.type === "solid") return `<a:solidFill>${colorXml(fill.color, alphaMul)}</a:solidFill>`;
  return gradientFillXml(fill.gradient, alphaMul);
}

function lineXml(
  stroke: { paint: PptxPaintSpec; widthPx: number } | null | undefined,
  scale: number,
  alphaMul: number,
): string {
  if (!stroke) return "";
  const width = Math.max(1, Math.round(stroke.widthPx * scale));
  return `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${fillXml(stroke.paint, alphaMul)}<a:round/><a:prstDash val="solid"/></a:ln>`;
}

function shadowXml(shadow: PptxShadowSpec | null | undefined, scale: number, alphaMul: number): string {
  if (!shadow) return "";
  const dx = shadow.x * scale;
  const dy = shadow.y * scale;
  const dist = Math.round(Math.hypot(dx, dy));
  const dir = Math.round(angleDeg(dx, dy) * 60000);
  const blur = Math.max(0, Math.round(shadow.blur * scale));
  return `<a:effectLst><a:outerShdw blurRad="${blur}" dist="${dist}" dir="${dir}" algn="ctr" rotWithShape="0">${colorXml(shadow.color, alphaMul)}</a:outerShdw></a:effectLst>`;
}

/* ---------- 几何 ---------- */

function xfrmXml(rect: PptxRectEmu, rotation = 0, flip?: { h?: boolean; v?: boolean }): string {
  const rot = rotation ? ` rot="${Math.round(rotation * 60000)}"` : "";
  const flipH = flip?.h ? ' flipH="1"' : "";
  const flipV = flip?.v ? ' flipV="1"' : "";
  return `<a:xfrm${rot}${flipH}${flipV}><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.max(1, Math.round(rect.width))}" cy="${Math.max(1, Math.round(rect.height))}"/></a:xfrm>`;
}

function isUniformRadius(radius: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number }): boolean {
  return radius.topLeft === radius.topRight && radius.topRight === radius.bottomRight && radius.bottomRight === radius.bottomLeft;
}

const KAPPA = 0.5522847498307936;

/** 逐角独立圆角矩形 → 单轮廓三次贝塞尔（节点本地 px）。 */
function roundedRectContours(
  width: number,
  height: number,
  radius: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number },
): { closed: boolean; anchors: { x: number; y: number; inX: number; inY: number; outX: number; outY: number }[] }[] {
  const maxR = Math.min(width, height) / 2;
  const tl = Math.min(Math.max(0, radius.topLeft), maxR);
  const tr = Math.min(Math.max(0, radius.topRight), maxR);
  const br = Math.min(Math.max(0, radius.bottomRight), maxR);
  const bl = Math.min(Math.max(0, radius.bottomLeft), maxR);
  const k = KAPPA;
  return [
    {
      closed: true,
      anchors: [
        { x: tl, y: 0, inX: -tl * k, inY: 0, outX: 0, outY: 0 },
        { x: width - tr, y: 0, inX: 0, inY: 0, outX: tr * k, outY: 0 },
        { x: width, y: tr, inX: 0, inY: -tr * k, outX: 0, outY: 0 },
        { x: width, y: height - br, inX: 0, inY: 0, outX: 0, outY: br * k },
        { x: width - br, y: height, inX: br * k, inY: 0, outX: 0, outY: 0 },
        { x: bl, y: height, inX: 0, inY: 0, outX: -bl * k, outY: 0 },
        { x: 0, y: height - bl, inX: 0, inY: bl * k, outX: 0, outY: 0 },
        { x: 0, y: tl, inX: 0, inY: 0, outX: 0, outY: -tl * k },
      ],
    },
  ];
}

interface Contour {
  closed: boolean;
  anchors: { x: number; y: number; inX: number; inY: number; outX: number; outY: number }[];
}

function custGeomXml(contours: readonly Contour[], widthPx: number, heightPx: number, scale: number): string {
  const local = (value: number): number => Math.round(value * scale);
  const w = Math.max(1, Math.round(widthPx * scale));
  const h = Math.max(1, Math.round(heightPx * scale));
  const parts: string[] = [];
  for (const contour of contours) {
    const anchors = contour.anchors;
    if (anchors.length < 2) continue;
    parts.push(`<a:moveTo><a:pt x="${local(anchors[0]!.x)}" y="${local(anchors[0]!.y)}"/></a:moveTo>`);
    const segments = contour.closed ? anchors.length : anchors.length - 1;
    for (let i = 0; i < segments; i += 1) {
      const a = anchors[i]!;
      const b = anchors[(i + 1) % anchors.length]!;
      const curved = a.outX !== 0 || a.outY !== 0 || b.inX !== 0 || b.inY !== 0;
      if (curved) {
        parts.push(
          `<a:cubicBezTo><a:pt x="${local(a.x + a.outX)}" y="${local(a.y + a.outY)}"/><a:pt x="${local(b.x + b.inX)}" y="${local(b.y + b.inY)}"/><a:pt x="${local(b.x)}" y="${local(b.y)}"/></a:cubicBezTo>`,
        );
      } else {
        parts.push(`<a:lnTo><a:pt x="${local(b.x)}" y="${local(b.y)}"/></a:lnTo>`);
      }
    }
    if (contour.closed) parts.push("<a:close/>");
  }
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="${w}" h="${h}">${parts.join("")}</a:path></a:pathLst></a:custGeom>`;
}

/* ---------- 形状 / 文本 / 图片 ---------- */

function shapeGeometryXml(op: PptxShapeOp, plan: PptxPagePlan): string {
  if (op.shape === "ellipse") return '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
  if (op.shape === "line") return '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>';
  if (op.shape === "path") {
    const widthPx = op.rect.width / plan.scale;
    const heightPx = op.rect.height / plan.scale;
    return custGeomXml(op.contours ?? [], widthPx, heightPx, plan.scale);
  }
  const radius = op.cornerRadius;
  if (radius.topLeft === 0 && radius.topRight === 0 && radius.bottomRight === 0 && radius.bottomLeft === 0) {
    return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  }
  if (isUniformRadius(radius)) {
    const widthPx = op.rect.width / plan.scale;
    const heightPx = op.rect.height / plan.scale;
    const minSide = Math.max(1, Math.min(widthPx, heightPx));
    const adj = Math.round(clamp01(radius.topLeft / minSide) * 50000);
    return `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`;
  }
  const widthPx = op.rect.width / plan.scale;
  const heightPx = op.rect.height / plan.scale;
  return custGeomXml(roundedRectContours(widthPx, heightPx, radius), widthPx, heightPx, plan.scale);
}

function shapeXml(op: PptxShapeOp, plan: PptxPagePlan, id: number): string {
  const opacity = op.opacity;
  const name = escapeXml(op.name || "Shape");
  const fill = op.shape === "line" ? "<a:noFill/>" : fillXml(op.fill, opacity);
  const line = lineXml(op.stroke, plan.scale, opacity);
  const effects = shadowXml(op.shadow, plan.scale, opacity);
  let xfrm: string;
  if (op.shape === "line" && op.lineEndpoints) {
    const { x1, y1, x2, y2 } = op.lineEndpoints;
    xfrm = xfrmXml(
      { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.max(1, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(y2 - y1)) },
      0,
      { h: x2 < x1, v: y2 < y1 },
    );
  } else {
    xfrm = xfrmXml(op.rect, op.rotation);
  }
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm}${shapeGeometryXml(op, plan)}${fill}${line}${effects}</p:spPr>` +
    `</p:sp>`
  );
}

function textBodyXml(op: PptxTextOp, plan: PptxPagePlan): string {
  const style = op.style;
  const scale = plan.scale;
  const fontUnit = scale / EMU_PER_PX; // 相对 96dpi 的缩放（1 px = 0.75 pt × fontUnit）
  const sz = Math.max(1, Math.round(style.fontSizePx * 75 * fontUnit));
  const lineSpacing = Math.max(1, Math.round(style.lineHeightPx * 75 * fontUnit));
  const paragraphSpacing = Math.max(0, Math.round(style.paragraphSpacingPx * 75 * fontUnit));
  const letterSpacing = Math.round(style.letterSpacingPx * 75 * fontUnit);
  const strokeLine = style.stroke
    ? `<a:ln w="${Math.max(1, Math.round(style.stroke.widthPx * scale))}">${fillXml(style.stroke.paint, op.opacity)}</a:ln>`
    : "";

  const rPr =
    `<a:rPr lang="en-US" sz="${sz}"${style.fontWeight >= 600 ? ' b="1"' : ""}${style.italic ? ' i="1"' : ""}${style.underline ? ' u="sng"' : ""}${style.strikethrough ? ' strike="sngStrike"' : ""}${letterSpacing ? ` spc="${letterSpacing}"` : ""}>` +
    strokeLine +
    fillXml(style.fill, op.opacity) +
    `<a:latin typeface="${escapeXml(style.fontFamily)}"/><a:ea typeface="${escapeXml(style.eaFontFamily)}"/>` +
    `</a:rPr>`;

  const alignMap: Record<string, string> = { left: "l", center: "ctr", right: "r", justify: "just" };
  const anchorMap: Record<string, string> = { top: "t", middle: "ctr", bottom: "b" };
  const paragraphs = op.paragraphs.length > 0 ? op.paragraphs : [{ lines: [""] }];
  const pXml = paragraphs
    .map((paragraph, index) => {
      const attrs: string[] = [`algn="${alignMap[style.align] ?? "l"}"`];
      const isList = style.listType !== "none" && paragraph.marker !== undefined;
      if (isList) {
        const marL = Math.round((paragraph.indentPx ?? style.fontSizePx * 1.2) * scale);
        const indent = -Math.round(style.fontSizePx * 0.7 * scale);
        attrs.push(`marL="${marL}"`, `indent="${indent}"`);
      }
      const pPrChildren: string[] = [];
      pPrChildren.push(`<a:lnSpc><a:spcPts val="${lineSpacing}"/></a:lnSpc>`);
      if (index > 0 && paragraphSpacing > 0) {
        pPrChildren.push(`<a:spcBef><a:spcPts val="${paragraphSpacing}"/></a:spcBef>`);
      }
      if (isList) {
        if (style.listType === "bulleted") {
          pPrChildren.push(`<a:buFont typeface="Arial"/><a:buChar char="${escapeXml(paragraph.marker ?? "•")}"/>`);
        } else {
          pPrChildren.push(`<a:buFont typeface="Arial"/><a:buAutoNum type="arabicPeriod"/>`);
        }
      } else {
        pPrChildren.push("<a:buNone/>");
      }
      const runs = paragraph.lines
        .map((line, lineIndex) =>
          `${lineIndex > 0 ? "<a:br/>" : ""}<a:r>${rPr}<a:t xml:space="preserve">${escapeXml(line)}</a:t></a:r>`,
        )
        .join("");
      return `<a:p><a:pPr ${attrs.join(" ")}>${pPrChildren.join("")}</a:pPr>${runs}</a:p>`;
    })
    .join("");

  const wrap = style.wrap === "none" ? "none" : "square";
  const anchor = anchorMap[style.verticalAlign] ?? "t";
  return (
    `<p:txBody>` +
    `<a:bodyPr wrap="${wrap}" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}" rtlCol="0"><a:noAutofit/></a:bodyPr>` +
    `<a:lstStyle/>${pXml}</p:txBody>`
  );
}

function textXml(op: PptxTextOp, plan: PptxPagePlan, id: number): string {
  const name = escapeXml(op.name || "Text");
  const effects = shadowXml(op.shadow, plan.scale, op.opacity);
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrmXml(op.rect, op.rotation)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln>${effects}</p:spPr>` +
    textBodyXml(op, plan) +
    `</p:sp>`
  );
}

function pictureGeometryXml(
  widthPx: number,
  heightPx: number,
  radius: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number },
  scale: number,
): string {
  if (radius.topLeft === 0 && radius.topRight === 0 && radius.bottomRight === 0 && radius.bottomLeft === 0) {
    return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  }
  if (isUniformRadius(radius)) {
    const minSide = Math.max(1, Math.min(widthPx, heightPx));
    const adj = Math.round(clamp01(radius.topLeft / minSide) * 50000);
    return `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`;
  }
  return custGeomXml(roundedRectContours(widthPx, heightPx, radius), widthPx, heightPx, scale);
}

function imageXml(op: PptxImageOp, plan: PptxPagePlan, id: number, relId: string): string {
  const name = escapeXml(op.name || "Image");
  const natW = op.naturalWidth;
  const natH = op.naturalHeight;
  let srcRect = "";
  if (natW > 0 && natH > 0) {
    const crop = op.cropPx;
    const l = Math.round(clamp01(crop.x / natW) * 100000);
    const t = Math.round(clamp01(crop.y / natH) * 100000);
    const r = Math.round(clamp01((natW - crop.x - crop.width) / natW) * 100000);
    const b = Math.round(clamp01((natH - crop.y - crop.height) / natH) * 100000);
    if (l || t || r || b) srcRect = `<a:srcRect l="${l}" t="${t}" r="${r}" b="${b}"/>`;
  }
  const opacityXml = op.opacity < 0.9999 ? `<a:alphaModFix amt="${Math.round(clamp01(op.opacity) * 100000)}"/>` : "";
  const widthPx = op.rect.width / plan.scale;
  const heightPx = op.rect.height / plan.scale;
  const geometry = pictureGeometryXml(widthPx, heightPx, op.cornerRadius, plan.scale);
  const effects = shadowXml(op.shadow, plan.scale, op.opacity);
  return (
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${relId}">${opacityXml}</a:blip>${srcRect}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrmXml(op.rect, op.rotation)}${geometry}<a:ln><a:noFill/></a:ln>${effects}</p:spPr>` +
    `</p:pic>`
  );
}

function rasterPictureXml(op: PptxRasterOp, id: number, relId: string): string {
  const name = escapeXml(op.name || "Raster");
  return (
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrmXml(op.rect)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr>` +
    `</p:pic>`
  );
}

function backgroundPictureXml(rect: PptxRectEmu, relId: string): string {
  return (
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="2" name="Background"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrmXml(rect)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr>` +
    `</p:pic>`
  );
}

/* ---------- 包结构 ---------- */

function contentTypesXml(
  slideCount: number,
  mediaExts: ReadonlySet<string>,
  hasFonts: boolean,
): string {
  const slideOverrides = Array.from(
    { length: slideCount },
    (_, index) =>
      `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  ).join("");
  const mediaDefaults = [...mediaExts]
    .sort()
    .map((ext) => {
      const mime = ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : "image/png";
      return `<Default Extension="${ext}" ContentType="${mime}"/>`;
    })
    .join("");
  const fontDefault = hasFonts ? '<Default Extension="fntdata" ContentType="application/x-fontdata"/>' : "";
  return `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    mediaDefaults +
    fontDefault +
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
    `<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>` +
    `<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>` +
    `<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    slideOverrides +
    `</Types>`;
}

function rootRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/officeDocument" Target="ppt/presentation.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="${REL_TYPE}/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`;
}

interface FontRelsPlan {
  fonts: readonly PptxEmbeddedFontPart[];
  /** 每个字体槽位的 rId（presentation.xml.rels 里） */
  slotIds: { fontIndex: number; slot: "regular" | "bold" | "italic" | "boldItalic"; relId: string; partName: string }[];
}

function buildFontRels(fonts: readonly PptxEmbeddedFontPart[], firstRelNumber: number): FontRelsPlan {
  const slotIds: FontRelsPlan["slotIds"] = [];
  let nextRel = firstRelNumber;
  let nextPart = 1;
  const slots: ("regular" | "bold" | "italic" | "boldItalic")[] = ["regular", "bold", "italic", "boldItalic"];
  fonts.forEach((font, fontIndex) => {
    for (const slot of slots) {
      if (!font[slot] || font[slot]!.length === 0) continue;
      const partName = `ppt/fonts/font${nextPart}.fntdata`;
      nextPart += 1;
      slotIds.push({ fontIndex, slot, relId: `rId${nextRel}`, partName });
      nextRel += 1;
    }
  });
  return { fonts, slotIds };
}

function presentationXml(
  slideCount: number,
  slideSize: SlideSize,
  fontRels: FontRelsPlan | null,
): string {
  const slideIds = Array.from(
    { length: slideCount },
    (_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`,
  ).join("");
  const sizeType =
    slideSize.cx === 12192000 && slideSize.cy === 6858000
      ? ' type="screen16x9"'
      : slideSize.cx === 9144000 && slideSize.cy === 6858000
        ? ' type="screen4x3"'
        : ' type="custom"';
  let embeddedFontLst = "";
  if (fontRels && fontRels.slotIds.length > 0) {
    const byFont = new Map<number, Map<string, string>>();
    for (const entry of fontRels.slotIds) {
      const slots = byFont.get(entry.fontIndex) ?? new Map<string, string>();
      slots.set(entry.slot, entry.relId);
      byFont.set(entry.fontIndex, slots);
    }
    const fontXml = [...byFont.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([fontIndex, slots]) => {
        const family = escapeXml(fontRels!.fonts[fontIndex]?.family ?? "");
        const slotXml = (["regular", "bold", "italic", "boldItalic"] as const)
          .map((slot) => {
            const rel = slots.get(slot);
            return rel ? `<p:${slot} r:id="${rel}"/>` : "";
          })
          .join("");
        return `<p:embeddedFont><p:font typeface="${family}"/>${slotXml}</p:embeddedFont>`;
      })
      .join("");
    embeddedFontLst = `<p:embeddedFontLst>${fontXml}</p:embeddedFontLst>`;
  }
  return `${XML_DECL}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${slideIds}</p:sldIdLst>` +
    `<p:sldSz cx="${slideSize.cx}" cy="${slideSize.cy}"${sizeType}/>` +
    `<p:notesSz cx="6858000" cy="9144000"/>` +
    embeddedFontLst +
    `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:defaultTextStyle>` +
    `</p:presentation>`;
}

function presentationRelsXml(slideCount: number, fontRels: FontRelsPlan | null): string {
  const items: string[] = [
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ];
  for (let index = 0; index < slideCount; index += 1) {
    items.push(
      `<Relationship Id="rId${index + 2}" Type="${REL_TYPE}/slide" Target="slides/slide${index + 1}.xml"/>`,
    );
  }
  let next = slideCount + 2;
  items.push(
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/presProps" Target="presProps.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/viewProps" Target="viewProps.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/tableStyles" Target="tableStyles.xml"/>`,
    `<Relationship Id="rId${next++}" Type="${REL_TYPE}/theme" Target="theme/theme1.xml"/>`,
  );
  for (const entry of fontRels?.slotIds ?? []) {
    items.push(
      `<Relationship Id="${entry.relId}" Type="${REL_TYPE}/font" Target="${entry.partName.replace(/^ppt\//, "")}"/>`,
    );
  }
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">${items.join("")}</Relationships>`;
}

const EMPTY_SP_TREE =
  `<p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
  `</p:spTree>`;

function slideMasterXml(): string {
  return `${XML_DECL}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    EMPTY_SP_TREE +
    `</p:cSld>` +
    `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>` +
    `</p:sldMaster>`;
}

function slideMasterRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_TYPE}/theme" Target="../theme/theme1.xml"/>` +
    `</Relationships>`;
}

function slideLayoutXml(): string {
  return `${XML_DECL}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">` +
    `<p:cSld name="Blank">${EMPTY_SP_TREE}</p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sldLayout>`;
}

function slideLayoutRelsXml(): string {
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
    `</Relationships>`;
}

function themeXml(): string {
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  const line = `<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
  return `${XML_DECL}<a:theme xmlns:a="${NS_A}" name="Office Theme">` +
    `<a:themeElements>` +
    `<a:clrScheme name="Office">` +
    `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>` +
    `<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="1F497D"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="EEECE1"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>` +
    `<a:accent2><a:srgbClr val="C0504D"/></a:accent2>` +
    `<a:accent3><a:srgbClr val="9BBB59"/></a:accent3>` +
    `<a:accent4><a:srgbClr val="8064A2"/></a:accent4>` +
    `<a:accent5><a:srgbClr val="4BACC6"/></a:accent5>` +
    `<a:accent6><a:srgbClr val="F79646"/></a:accent6>` +
    `<a:hlink><a:srgbClr val="0000FF"/></a:hlink>` +
    `<a:folHlink><a:srgbClr val="800080"/></a:folHlink>` +
    `</a:clrScheme>` +
    `<a:fontScheme name="Office">` +
    `<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>` +
    `<a:fmtScheme name="Office">` +
    `<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>` +
    `<a:lnStyleLst>${line}${line}${line}</a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>` +
    `</a:fmtScheme>` +
    `</a:themeElements>` +
    `<a:objectDefaults/><a:extraClrSchemeLst/>` +
    `</a:theme>`;
}

function presPropsXml(): string {
  return `${XML_DECL}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`;
}

function viewPropsXml(): string {
  return `${XML_DECL}<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" lastView="sldThumbnailView">` +
    `<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>` +
    `<p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr>` +
    `<p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr>` +
    `<p:gridSpacing cx="76200" cy="76200"/>` +
    `</p:viewPr>`;
}

function tableStylesXml(): string {
  return `${XML_DECL}<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;
}

function corePropsXml(): string {
  return `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>Sqraft</dc:title><dc:creator>Sqraft</dc:creator><cp:lastModifiedBy>Sqraft</cp:lastModifiedBy><cp:revision>1</cp:revision>` +
    `</cp:coreProperties>`;
}

function appPropsXml(slideCount: number): string {
  return `${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>Sqraft</Application><PresentationFormat>On-screen Show</PresentationFormat><Slides>${slideCount}</Slides>` +
    `<Notes>0</Notes><HiddenSlides>0</HiddenSlides><MMClips>0</MMClips><ScaleCrop>false</ScaleCrop>` +
    `<LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0000</AppVersion>` +
    `</Properties>`;
}

function slideBackgroundXml(background: PptxPagePlan["background"]): string {
  if (background.kind === "solid") {
    return `<p:bg><p:bgPr><a:solidFill>${colorXml(background.color)}</a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
  }
  if (background.kind === "gradient") {
    return `<p:bg><p:bgPr>${gradientFillXml(background.gradient, 1)}<a:effectLst/></p:bgPr></p:bg>`;
  }
  return "";
}

interface SlideBuildResult {
  xml: string;
  rels: string[];
  media: { partName: string; file: PptxMediaFile }[];
}

function mediaRelType(): string {
  return `${REL_TYPE}/image`;
}

function buildSlide(
  slide: PptxEditableSlideInput,
  slideIndex: number,
  mediaState: { nextNumber: number; mediaExts: Set<string>; parts: Record<string, Uint8Array> },
): SlideBuildResult {
  const { plan, media } = slide;
  const rels: string[] = [
    `<Relationship Id="rId1" Type="${REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
  ];
  const mediaParts: { partName: string; file: PptxMediaFile }[] = [];
  const addMedia = (file: PptxMediaFile | undefined, label: string): string => {
    if (!file || !file.bytes || file.bytes.length === 0) {
      throw new Error(`第 ${slideIndex + 1} 页缺少${label}媒体`);
    }
    const number = mediaState.nextNumber;
    mediaState.nextNumber += 1;
    const partName = `ppt/media/image${number}.${file.ext}`;
    mediaState.mediaExts.add(file.ext);
    mediaState.parts[partName] = file.bytes;
    const relId = `rId${rels.length + 1}`;
    rels.push(`<Relationship Id="${relId}" Type="${mediaRelType()}" Target="../media/image${number}.${file.ext}"/>`);
    mediaParts.push({ partName, file });
    return relId;
  };

  const shapes: string[] = [];
  let nextId = 2;

  if (plan.background.kind === "raster") {
    const relId = addMedia(media?.background, "背景图");
    shapes.push(backgroundPictureXml(plan.background.rect, relId));
    nextId += 1;
  }

  for (const op of plan.ops) {
    const id = nextId;
    nextId += 1;
    switch (op.kind) {
      case "shape":
        shapes.push(shapeXml(op, plan, id));
        break;
      case "text":
        shapes.push(textXml(op, plan, id));
        break;
      case "image": {
        const relId = addMedia(media?.byNode[op.nodeId], `图片「${op.name}」`);
        shapes.push(imageXml(op, plan, id, relId));
        break;
      }
      case "raster": {
        const relId = addMedia(media?.byNode[op.nodeId], `栅格降级「${op.name}」`);
        shapes.push(rasterPictureXml(op, id, relId));
        break;
      }
    }
  }

  const bg = slideBackgroundXml(plan.background);
  const xml =
    `${XML_DECL}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:cSld>${bg}<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    shapes.join("") +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`;
  return {
    xml,
    rels,
    media: mediaParts,
  };
}

/**
 * 生成可编辑 PPTX：按规划与媒体字节打包最小 OOXML。
 * `slides` 顺序即幻灯片顺序；输出确定性（固定 ZIP 时间、顺序 id）。
 */
export function buildEditablePptx(
  slides: readonly PptxEditableSlideInput[],
  slideSize: SlideSize,
  options: BuildEditablePptxOptions = {},
): Uint8Array {
  if (slides.length === 0) throw new Error("至少需要一页幻灯片");
  if (slideSize.cx <= 0 || slideSize.cy <= 0) throw new Error("幻灯片尺寸非法");

  const xml = (text: string): [Uint8Array, { level: 0 | 6 }] => [strToU8(text), { level: 6 }];
  const mediaState = {
    nextNumber: 1,
    mediaExts: new Set<string>(),
    parts: {} as Record<string, Uint8Array>,
  };
  const slideResults: SlideBuildResult[] = slides.map((slide, index) => buildSlide(slide, index, mediaState));

  const fonts = options.fonts ?? [];
  const fontRels = buildFontRels(fonts, slides.length + 6);
  const hasFonts = fontRels.slotIds.length > 0;

  const files: Zippable = {
    "[Content_Types].xml": xml(contentTypesXml(slides.length, mediaState.mediaExts, hasFonts)),
    "_rels/.rels": xml(rootRelsXml()),
    "docProps/core.xml": xml(corePropsXml()),
    "docProps/app.xml": xml(appPropsXml(slides.length)),
    "ppt/presentation.xml": xml(presentationXml(slides.length, slideSize, hasFonts ? fontRels : null)),
    "ppt/_rels/presentation.xml.rels": xml(presentationRelsXml(slides.length, hasFonts ? fontRels : null)),
    "ppt/presProps.xml": xml(presPropsXml()),
    "ppt/viewProps.xml": xml(viewPropsXml()),
    "ppt/tableStyles.xml": xml(tableStylesXml()),
    "ppt/theme/theme1.xml": xml(themeXml()),
    "ppt/slideMasters/slideMaster1.xml": xml(slideMasterXml()),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": xml(slideMasterRelsXml()),
    "ppt/slideLayouts/slideLayout1.xml": xml(slideLayoutXml()),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": xml(slideLayoutRelsXml()),
  };

  slideResults.forEach((result, index) => {
    const number = index + 1;
    files[`ppt/slides/slide${number}.xml`] = xml(result.xml);
    files[`ppt/slides/_rels/slide${number}.xml.rels`] = xml(
      `${XML_DECL}<Relationships xmlns="${NS_REL}">${result.rels.join("")}</Relationships>`,
    );
  });

  for (const partName of Object.keys(mediaState.parts)) {
    const bytes = mediaState.parts[partName];
    if (bytes) files[partName] = [bytes, { level: 0 }];
  }

  for (const entry of fontRels.slotIds) {
    const font = fonts[entry.fontIndex];
    const bytes = font?.[entry.slot];
    if (bytes) files[entry.partName] = [bytes, { level: 6 }];
  }

  return zipSync(files, { mtime: PPTX_ZIP_MTIME });
}

/* ---------- 可选：从整份规划构建（无媒体 / 字体时便于测试） ---------- */

export function buildEditablePptxFromPlan(
  plan: PptxEditablePlan,
  options: {
    slideSize: SlideSize;
    mediaByPage?: Record<string, PptxSlideMedia>;
    fonts?: readonly PptxEmbeddedFontPart[];
  },
): Uint8Array {
  const slides: PptxEditableSlideInput[] = plan.pages.map((page) => ({
    plan: page,
    media: options.mediaByPage?.[page.pageId],
  }));
  return buildEditablePptx(slides, options.slideSize, { fonts: options.fonts });
}

export type { PptxFallbackReason, PptxGradientSpec, PptxOp };
