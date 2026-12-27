/**
 * PPT 原生可编辑导出（R21 / ADR-0055）：纯函数规划器。
 *
 * 输入文档、导出页序、画布比例与选项，输出每页的幻灯片背景、按 z 序排列的原生 /
 * 降级操作、降级清单与字体清单。不碰 DOM，文本度量由调用方注入，可在 Node 下单测。
 *
 * 预检（对话框）与真正导出共用这一份结果，保证清单与实际一致。
 */
import {
  DEFAULT_TEXT_FONT_FAMILY,
  ZERO_CORNER_RADIUS,
  cornerRadiusOf,
  effectPadding,
  fontSizeOf,
  fontWeightOf,
  layoutText,
  letterSpacingPx,
  lineHeightPx,
  maskPlan,
  polygonPoints,
  resolveNumericStyle,
  resolvePaint,
  resolvePaintSpec,
  subtreeWorldBounds,
  worldQuad,
  worldRotation,
  type CornerRadius,
  type DocNode,
  type DocState,
  type MeasureText,
  type NodeId,
  type NodeStyle,
  type Rect,
  type ResolvedPaint,
  type TextAlign,
  type TextVerticalAlign,
  type ThemeMode,
  type VectorPath,
} from "@sqraft/core";
import { containRect, slideSizeOf, type PptxRatio, type SlideRect, type SlideSize } from "./pptx-export";

/* ---------- 规划结果类型（供 XML 构造、栅格渲染、对话框预检共用） ---------- */

export interface PptxRectEmu {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PptxGradientSpec {
  type: "linear" | "radial";
  from: { x: number; y: number };
  to: { x: number; y: number };
  focus?: { x: number; y: number };
  stops: { offset: number; color: string }[];
}

export type PptxPaintSpec =
  | { type: "solid"; color: string }
  | { type: "gradient"; gradient: PptxGradientSpec };

export interface PptxShadowSpec {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
}

export type PptxFallbackReason =
  | "blur"
  | "inner-shadow"
  | "effect"
  | "mask"
  | "gradient-unsupported"
  | "clip-overflow"
  | "opacity-container"
  | "path-unsupported"
  | "text-unsupported"
  | "text-truncated"
  | "other";

export interface PptxFallbackEntry {
  pageId: NodeId;
  pageName: string;
  nodeId: NodeId;
  nodeName: string;
  reason: PptxFallbackReason;
  /** true = 整棵子树被栅格化；false = 仅提示（如截断文本仍可编辑） */
  rasterized: boolean;
}

export interface PptxPathContour {
  closed: boolean;
  anchors: { x: number; y: number; inX: number; inY: number; outX: number; outY: number }[];
}

export type PptxShapeKind = "rect" | "ellipse" | "line" | "path";

export interface PptxShapeOp {
  kind: "shape";
  nodeId: NodeId;
  name: string;
  shape: PptxShapeKind;
  /** 未旋转的包围盒（幻灯片 EMU） */
  rect: PptxRectEmu;
  rotation: number;
  fill: PptxPaintSpec | null;
  stroke: { paint: PptxPaintSpec; widthPx: number } | null;
  /** 圆角（px，文档单位）；非矩形为全 0 */
  cornerRadius: CornerRadius;
  /** path / polygon 的自定义几何（节点本地 px 坐标，原点在节点左上角） */
  contours?: PptxPathContour[];
  fillRule?: "nonzero" | "evenodd";
  /** 直线（line 节点且无 vector）：画布上按父坐标系对角线绘制，这里给幻灯片 EMU 两端点 */
  lineEndpoints?: { x1: number; y1: number; x2: number; y2: number };
  opacity: number;
  shadow: PptxShadowSpec | null;
}

export interface PptxTextParagraph {
  lines: string[];
  /** 列表标记（项目符号 / 编号），仅段首 */
  marker?: string;
  /** 列表缩进（px，文档单位）；非列表为 0 */
  indentPx?: number;
}

export interface PptxTextStyleSpec {
  fontFamily: string;
  eaFontFamily: string;
  fontSizePx: number;
  fontWeight: number;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  fill: PptxPaintSpec;
  stroke: { paint: PptxPaintSpec; widthPx: number } | null;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  lineHeightPx: number;
  paragraphSpacingPx: number;
  letterSpacingPx: number;
  wrap: "none" | "square";
  listType: "none" | "bulleted" | "numbered";
}

export interface PptxTextOp {
  kind: "text";
  nodeId: NodeId;
  name: string;
  rect: PptxRectEmu;
  rotation: number;
  opacity: number;
  paragraphs: PptxTextParagraph[];
  style: PptxTextStyleSpec;
  shadow: PptxShadowSpec | null;
  truncated: boolean;
}

export interface PptxImageOp {
  kind: "image";
  nodeId: NodeId;
  name: string;
  rect: PptxRectEmu;
  rotation: number;
  opacity: number;
  assetId?: string;
  sourceUrl?: string;
  /** 原图像素坐标下的裁切区域 */
  cropPx: Rect;
  naturalWidth: number;
  naturalHeight: number;
  cornerRadius: CornerRadius;
  shadow: PptxShadowSpec | null;
}

export interface PptxRasterOp {
  kind: "raster";
  nodeId: NodeId;
  name: string;
  reason: PptxFallbackReason;
  /** 幻灯片 EMU 目标矩形（已含效果外扩） */
  rect: PptxRectEmu;
  /** 需要渲染的页面局部包围盒（px）：世界坐标减页面原点 */
  boundsPx: Rect;
  /** 蒙版对：蒙版节点与被遮目标 */
  maskId?: NodeId;
  targetId?: NodeId;
}

export type PptxOp = PptxShapeOp | PptxTextOp | PptxImageOp | PptxRasterOp;

export type PptxSlideBackground =
  | { kind: "solid"; color: string }
  | { kind: "gradient"; gradient: PptxGradientSpec }
  | { kind: "raster"; pageId: NodeId; rect: PptxRectEmu; boundsPx: Rect };

export interface PptxPagePlan {
  pageId: NodeId;
  pageName: string;
  slideSize: SlideSize;
  pageSize: { width: number; height: number };
  contain: SlideRect;
  /** EMU / px */
  scale: number;
  background: PptxSlideBackground;
  ops: PptxOp[];
  fallbacks: PptxFallbackEntry[];
}

export interface PptxUsedFont {
  family: string;
  weight: number;
  italic: boolean;
}

export interface PptxFontCandidate extends PptxUsedFont {
  source: "doc" | "geist" | "system";
}

export interface PptxFontReport {
  used: PptxUsedFont[];
  /** 开启嵌入时按来源列出的候选字体；关闭时为空 */
  toEmbed: PptxFontCandidate[];
  /** 未嵌入且不在跨平台常见字体白名单内的族；开启嵌入时由字体模块再追加嵌入失败项 */
  fallbackFamilies: string[];
}

export interface PptxEditablePlan {
  pages: PptxPagePlan[];
  fallbacks: PptxFallbackEntry[];
  fonts: PptxFontReport;
}

export interface PptxPlanSummary {
  /** 原生元素数量（形状 + 文本 + 图片） */
  nativeCount: number;
  /** 栅格化子树数量（含蒙版对，不含背景图） */
  rasterCount: number;
  /** 全部降级清单条目（含仅提示的截断文本） */
  fallbackEntries: PptxFallbackEntry[];
  fontFallbackFamilies: string[];
  toEmbed: PptxFontCandidate[];
}

export interface PptxEditablePlanInput {
  doc: DocState;
  pageIds: readonly NodeId[];
  ratio: PptxRatio;
  /** 根主题（画布当前主题）；画板 / 页面 themeMode 覆盖照常生效 */
  theme?: ThemeMode | null;
  embedFonts?: boolean;
  measure: MeasureText;
  /** 跨平台常见字体白名单（测试可注入） */
  safeFonts?: readonly string[];
}

/* ---------- 字体 ----- */

/** 跨平台常见字体白名单（不区分大小写）：未嵌入时不在表内即提示回退。 */
export const PPTX_SAFE_FONTS: readonly string[] = [
  "Arial",
  "Helvetica",
  "Times New Roman",
  "Courier New",
  "Calibri",
  "Cambria",
  "Consolas",
  "Georgia",
  "Verdana",
  "Tahoma",
  "Trebuchet MS",
  "Segoe UI",
  "Microsoft YaHei",
  "SimSun",
  "SimHei",
  "PingFang SC",
  "Hiragino Sans",
  "Apple SD Gothic Neo",
  "Yu Gothic",
  "Malgun Gothic",
  "Noto Sans",
  "Noto Sans SC",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
];

const GENERIC_FAMILIES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "-apple-system",
  "blinkmacsystemfont",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "inherit",
  "initial",
  "unset",
]);

const CJK_FAMILY_RE =
  /pingfang|hiragino|yahei|simsun|simhei|songti|heiti|kaiti|fangsong|yu gothic|malgun|apple sd gothic|noto sans (sc|tc|jp|kr|cjk)|source han|meiryo|ms gothic|wenquanyi|sarasa|dengxian/i;

function parseFontStack(raw: string | undefined): string[] {
  const source = raw && raw.trim() ? raw : DEFAULT_TEXT_FONT_FAMILY;
  return source
    .split(",")
    .map((part) => part.trim().replace(/^['"]|['"]$/g, "").trim())
    .filter((part) => part.length > 0 && !GENERIC_FAMILIES.has(part.toLowerCase()));
}

export interface PptxFontStack {
  latin: string;
  ea: string;
}

/** CSS 字体栈 → PPTX 的 a:latin 首族与 a:ea 首个 CJK 族。 */
export function mapFontStack(raw: string | undefined): PptxFontStack {
  const families = parseFontStack(raw);
  const latin = families[0] ?? "Calibri";
  const ea = families.find((family) => CJK_FAMILY_RE.test(family)) ?? latin;
  return { latin, ea };
}

function fontSourceOf(doc: DocState, family: string): "doc" | "geist" | "system" {
  const lower = family.toLowerCase();
  if ((doc.fonts ?? []).some((font) => font.family.toLowerCase() === lower)) return "doc";
  if (lower === "geist variable" || lower === "geist" || lower === "geist mono") return "geist";
  return "system";
}

/* ---------- 通用小工具 ---------- */

function roundEmu(value: number): number {
  return Math.round(value);
}

function uniqueBy<T>(items: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function contoursOfVector(vector: VectorPath): PptxPathContour[] {
  return vector.contours
    .filter((contour) => contour.anchors.length >= 2)
    .map((contour) => ({
      closed: contour.closed,
      anchors: contour.anchors.map((anchor) => ({
        x: anchor.x,
        y: anchor.y,
        inX: anchor.inX,
        inY: anchor.inY,
        outX: anchor.outX,
        outY: anchor.outY,
      })),
    }));
}

function contoursOfPolygon(node: DocNode): PptxPathContour[] {
  const points = polygonPoints(node.sides, node.width, node.height);
  return [
    {
      closed: true,
      anchors: points.map((point) => ({ x: point.x, y: point.y, inX: 0, inY: 0, outX: 0, outY: 0 })),
    },
  ];
}

function vectorSupported(vector: VectorPath): boolean {
  const usable = vector.contours.filter((contour) => contour.anchors.length >= 2);
  if (usable.length === 0) return true; // 空路径：不绘制
  if (vector.fillRule === "evenodd" && usable.length > 1) return false;
  return true;
}

function resolvedToPaintSpec(resolved: ResolvedPaint | undefined): PptxPaintSpec | null {
  if (!resolved) return null;
  if (resolved.type === "solid") return { type: "solid", color: resolved.color };
  const gradient = resolved.gradient;
  if (gradient.type !== "linear" && gradient.type !== "radial") return null;
  return {
    type: "gradient",
    gradient: {
      type: gradient.type,
      from: { ...gradient.from },
      to: { ...gradient.to },
      ...(gradient.focus ? { focus: { ...gradient.focus } } : {}),
      stops: gradient.stops.map((stop) => ({ offset: stop.offset, color: stop.color })),
    },
  };
}

function isUnsupportedGradient(resolved: ResolvedPaint | undefined): boolean {
  return Boolean(
    resolved &&
      resolved.type === "gradient" &&
      resolved.gradient.type !== "linear" &&
      resolved.gradient.type !== "radial",
  );
}

interface ResolvedShadow {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
}

interface EffectSummary {
  hasBlur: boolean;
  hasInnerShadow: boolean;
  shadows: ResolvedShadow[];
  anyVisible: boolean;
}

function summarizeEffects(doc: DocState, style: NodeStyle, theme: ThemeMode): EffectSummary {
  const summary: EffectSummary = { hasBlur: false, hasInnerShadow: false, shadows: [], anyVisible: false };
  for (const effect of style.effects ?? []) {
    if (!effect.visible) continue;
    if (effect.type === "layer-blur" || effect.type === "backdrop-blur") {
      summary.hasBlur = true;
      summary.anyVisible = true;
    } else if (effect.type === "inner-shadow" || effect.type === "drop-shadow") {
      const color = resolvePaint(doc, effect.color, theme);
      // 与渲染器一致：颜色解析不出来的阴影会被跳过，不参与绘制
      if (!color) continue;
      summary.anyVisible = true;
      if (effect.type === "inner-shadow") {
        summary.hasInnerShadow = true;
        continue;
      }
      summary.shadows.push({ x: effect.x, y: effect.y, blur: effect.blur, spread: effect.spread, color });
    }
  }
  return summary;
}

function nativeShadowOf(summary: EffectSummary): PptxShadowSpec | null {
  if (summary.hasBlur || summary.hasInnerShadow) return null;
  if (summary.shadows.length !== 1) return null;
  const shadow = summary.shadows[0]!;
  if (shadow.spread !== 0) return null;
  return { x: shadow.x, y: shadow.y, blur: shadow.blur, spread: 0, color: shadow.color };
}

/** 节点自身的可见效果是否无法原生表达。 */
function effectFallbackReason(summary: EffectSummary, hasVisibleChildren: boolean): PptxFallbackReason | null {
  if (!summary.anyVisible) return null;
  if (summary.hasBlur) return "blur";
  if (summary.hasInnerShadow) return "inner-shadow";
  // 容器效果作用在整棵子树上，摊平后的单个形状投影对不上；多投影 / 带 spread 的投影也不原生
  if (hasVisibleChildren) return "effect";
  if (summary.shadows.length !== 1) return "effect";
  if (summary.shadows[0]!.spread !== 0) return "effect";
  return null;
}

const CLIP_CONTAINERS = new Set(["frame", "component", "componentSet", "instance"]);

function hasVisibleChildren(doc: DocState, node: DocNode): boolean {
  return node.children.some((id) => {
    const child = doc.nodes[id];
    return Boolean(child && child.visible);
  });
}

interface WPoint {
  x: number;
  y: number;
}

/**
 * 点（位于 `parent` 的内容坐标系）→ 世界坐标。
 * 与 `worldQuad` 同一套变换：逐层加上节点偏移并绕节点中心旋转。
 */
function parentPointToWorld(doc: DocState, parent: DocNode | undefined, px: number, py: number): WPoint {
  let point: WPoint = { x: px, y: py };
  let current = parent;
  while (current) {
    const gx = current.x;
    const gy = current.y;
    const cx = gx + current.width / 2;
    const cy = gy + current.height / 2;
    const angle = ((current.rotation || 0) * Math.PI) / 180;
    const x = point.x + gx;
    const y = point.y + gy;
    if (!angle) {
      point = { x, y };
    } else {
      const dx = x - cx;
      const dy = y - cy;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      point = { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
    }
    current = current.parentId ? doc.nodes[current.parentId] : undefined;
  }
  return point;
}

function quadCenter(quad: readonly WPoint[]): WPoint {
  return { x: (quad[0]!.x + quad[2]!.x) / 2, y: (quad[0]!.y + quad[2]!.y) / 2 };
}

function quadBounds(quad: readonly WPoint[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of quad) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function rectIntersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function insideRoundedRect(x: number, y: number, width: number, height: number, radius: CornerRadius, eps: number): boolean {
  if (x < -eps || y < -eps || x > width + eps || y > height + eps) return false;
  const maxR = Math.min(width, height) / 2;
  const tl = Math.min(Math.max(0, radius.topLeft ?? 0), maxR);
  const tr = Math.min(Math.max(0, radius.topRight ?? 0), maxR);
  const br = Math.min(Math.max(0, radius.bottomRight ?? 0), maxR);
  const bl = Math.min(Math.max(0, radius.bottomLeft ?? 0), maxR);
  const corner = (cx: number, cy: number, r: number, px: number, py: number, cornerX: 0 | 1, cornerY: 0 | 1): boolean => {
    if (r <= 0) return true;
    const inSquareX = cornerX === 0 ? px < cx : px > cx;
    const inSquareY = cornerY === 0 ? py < cy : py > cy;
    if (!inSquareX || !inSquareY) return true;
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= (r + eps) * (r + eps);
  };
  if (!corner(tl, tl, tl, x, y, 0, 0)) return false;
  if (!corner(width - tr, tr, tr, x, y, 1, 0)) return false;
  if (!corner(width - br, height - br, br, x, y, 1, 1)) return false;
  if (!corner(bl, height - bl, bl, x, y, 0, 1)) return false;
  return true;
}

function containerClipOverflows(doc: DocState, container: DocNode, styled: NodeStyle): boolean {
  const quad = worldQuad(doc, container.id);
  if (!quad) return false;
  const center = quadCenter(quad);
  const rotation = ((worldRotation(doc, container.id) || 0) * Math.PI) / 180;
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const radius = cornerRadiusOf(styled);
  const eps = 0.5;

  const check = (nodeId: NodeId): boolean => {
    const node = doc.nodes[nodeId];
    if (!node || !node.visible) return false;
    const pad = Math.max(0, node.style.strokeWidth ?? 0) / 2 + effectPadding(node.style.effects);
    const nodeQuad = worldQuad(doc, node.id, {
      x: node.x - pad,
      y: node.y - pad,
      width: node.width + pad * 2,
      height: node.height + pad * 2,
    });
    if (nodeQuad) {
      for (const point of nodeQuad) {
        const dx = point.x - center.x;
        const dy = point.y - center.y;
        const lx = dx * cos - dy * sin + container.width / 2;
        const ly = dx * sin + dy * cos + container.height / 2;
        if (!insideRoundedRect(lx, ly, container.width, container.height, radius, eps)) return true;
      }
    }
    for (const child of node.children) {
      if (check(child)) return true;
    }
    return false;
  };

  for (const child of container.children) {
    if (check(child)) return true;
  }
  return false;
}

/* ---------- 规划器主体 ---------- */

interface PageContext {
  doc: DocState;
  page: DocNode;
  pageTheme: ThemeMode;
  contain: SlideRect;
  scale: number;
  measure: MeasureText;
  ops: PptxOp[];
  fallbacks: PptxFallbackEntry[];
  usedFonts: PptxUsedFont[];
  /** 图片自然尺寸已知的节点（未使用，保留扩展位） */
}

function pageLocalBounds(bounds: Rect, page: DocNode): Rect {
  return { x: bounds.x - page.x, y: bounds.y - page.y, width: bounds.width, height: bounds.height };
}

function toSlideRect(rect: Rect, ctx: PageContext): PptxRectEmu {
  return {
    x: roundEmu(ctx.contain.x + rect.x * ctx.scale),
    y: roundEmu(ctx.contain.y + rect.y * ctx.scale),
    width: Math.max(1, roundEmu(rect.width * ctx.scale)),
    height: Math.max(1, roundEmu(rect.height * ctx.scale)),
  };
}

function nodeSlideRect(ctx: PageContext, node: DocNode): PptxRectEmu | null {
  const quad = worldQuad(ctx.doc, node.id);
  if (!quad) return null;
  const center = quadCenter(quad);
  const width = Math.max(1, roundEmu(node.width * ctx.scale));
  const height = Math.max(1, roundEmu(node.height * ctx.scale));
  const left = center.x - ctx.page.x - node.width / 2;
  const top = center.y - ctx.page.y - node.height / 2;
  return {
    x: roundEmu(ctx.contain.x + left * ctx.scale),
    y: roundEmu(ctx.contain.y + top * ctx.scale),
    width,
    height,
  };
}

function nodeIntersectsPage(ctx: PageContext, node: DocNode): boolean {
  const quad = worldQuad(ctx.doc, node.id);
  if (!quad) return false;
  const bounds = quadBounds(quad);
  const local = pageLocalBounds(bounds, ctx.page);
  // 旋转后的外接框与页面矩形相交即保留（宁可保留不全，不要漏掉可见部分）
  return rectIntersects(local, { x: 0, y: 0, width: ctx.page.width, height: ctx.page.height });
}

function addFallback(
  ctx: PageContext,
  node: DocNode,
  reason: PptxFallbackReason,
  opts: { rasterized?: boolean } = {},
): void {
  ctx.fallbacks.push({
    pageId: ctx.page.id,
    pageName: ctx.page.name,
    nodeId: node.id,
    nodeName: node.name,
    reason,
    rasterized: opts.rasterized ?? true,
  });
}

function addRasterFallbackForNode(ctx: PageContext, node: DocNode, reason: PptxFallbackReason): void {
  const bounds = subtreeWorldBounds(ctx.doc, node.id);
  if (!bounds) return;
  const local = pageLocalBounds(bounds, ctx.page);
  if (!rectIntersects(local, { x: 0, y: 0, width: ctx.page.width, height: ctx.page.height })) return;
  ctx.ops.push({
    kind: "raster",
    nodeId: node.id,
    name: node.name,
    reason,
    rect: toSlideRect(local, ctx),
    boundsPx: local,
  });
  addFallback(ctx, node, reason, { rasterized: true });
}

function addMaskFallback(ctx: PageContext, mask: DocNode, target: DocNode): void {
  const bounds = subtreeWorldBounds(ctx.doc, target.id);
  if (!bounds) return;
  const local = pageLocalBounds(bounds, ctx.page);
  if (!rectIntersects(local, { x: 0, y: 0, width: ctx.page.width, height: ctx.page.height })) return;
  ctx.ops.push({
    kind: "raster",
    nodeId: target.id,
    name: target.name,
    reason: "mask",
    rect: toSlideRect(local, ctx),
    boundsPx: local,
    maskId: mask.id,
    targetId: target.id,
  });
  addFallback(ctx, target, "mask", { rasterized: true });
}

function recordFontUse(ctx: PageContext, style: NodeStyle): PptxFontStack {
  const stack = mapFontStack(style.fontFamily);
  const weight = fontWeightOf(style);
  const italic = style.fontStyle === "italic";
  ctx.usedFonts.push({ family: stack.latin, weight, italic });
  if (stack.ea.toLowerCase() !== stack.latin.toLowerCase()) {
    ctx.usedFonts.push({ family: stack.ea, weight, italic });
  }
  return stack;
}

function textOpOf(ctx: PageContext, node: DocNode, styled: NodeStyle): PptxTextOp | null {
  const rect = nodeSlideRect(ctx, node);
  if (!rect) return null;
  const theme = node.themeMode ?? ctx.pageTheme;
  const mode = node.textAutoResize ?? "auto-width";
  const layout = layoutText(node.text ?? "", styled, {
    measure: ctx.measure,
    listType: node.listType,
    maxWidth: mode === "auto-width" ? undefined : node.width,
    maxHeight: mode === "fixed" ? node.height : undefined,
    truncate: node.truncate,
  });

  // 段落：按 layout.lines 的 paragraph 序号分组，组内每行写显式换行
  const paragraphs: PptxTextParagraph[] = [];
  for (const line of layout.lines) {
    let group = paragraphs[line.paragraph];
    if (!group) {
      group = { lines: [] };
      paragraphs[line.paragraph] = group;
    }
    group.lines.push(line.text);
    if (line.marker && !group.marker) group.marker = line.marker;
    if (line.indent && group.indentPx === undefined) group.indentPx = line.indent;
  }
  for (let index = 0; index < paragraphs.length; index += 1) {
    if (!paragraphs[index]) paragraphs[index] = { lines: [""] };
  }

  const stack = recordFontUse(ctx, styled);
  const fillResolved = resolvePaintSpec(ctx.doc, styled.fill, theme);
  const fill = resolvedToPaintSpec(fillResolved) ?? { type: "solid", color: "#000000" };
  const strokeResolved = resolvePaintSpec(ctx.doc, styled.stroke, theme);
  const stroke = strokeResolved
    ? { paint: resolvedToPaintSpec(strokeResolved)!, widthPx: styled.strokeWidth ?? 1 }
    : null;
  const effects = summarizeEffects(ctx.doc, styled, theme);
  const shadow = nativeShadowOf(effects);
  const align = styled.textAlign ?? "left";
  const verticalAlign = styled.textVerticalAlign ?? "top";
  const decoration = styled.textDecoration ?? "none";

  return {
    kind: "text",
    nodeId: node.id,
    name: node.name,
    rect,
    rotation: worldRotation(ctx.doc, node.id),
    opacity: node.opacity ?? 1,
    paragraphs,
    style: {
      fontFamily: stack.latin,
      eaFontFamily: stack.ea,
      fontSizePx: fontSizeOf(styled),
      fontWeight: fontWeightOf(styled),
      italic: styled.fontStyle === "italic",
      underline: decoration === "underline",
      strikethrough: decoration === "strikethrough",
      fill,
      stroke,
      align,
      verticalAlign,
      lineHeightPx: lineHeightPx(styled),
      paragraphSpacingPx: styled.paragraphSpacing ?? 0,
      letterSpacingPx: letterSpacingPx(styled),
      wrap: mode === "auto-width" ? "none" : "square",
      listType: node.listType ?? "none",
    },
    shadow,
    truncated: layout.truncated,
  };
}

function planBackground(ctx: PageContext): PptxSlideBackground {
  const page = ctx.page;
  const fill = resolvePaintSpec(ctx.doc, page.style.fill, ctx.pageTheme) ?? { type: "solid", color: "#ffffff" };
  if (page.backgroundImage || isUnsupportedGradient(fill)) {
    return {
      kind: "raster",
      pageId: page.id,
      rect: { ...ctx.contain },
      boundsPx: { x: 0, y: 0, width: page.width, height: page.height },
    };
  }
  if (fill.type === "solid") return { kind: "solid", color: fill.color };
  return { kind: "gradient", gradient: (resolvedToPaintSpec(fill) as { type: "gradient"; gradient: PptxGradientSpec }).gradient };
}

function emitShapeLike(
  ctx: PageContext,
  node: DocNode,
  styled: NodeStyle,
  shape: PptxShapeKind,
  opts: { fill?: PptxPaintSpec | null; stroke?: { paint: PptxPaintSpec; widthPx: number } | null; cornerRadius?: CornerRadius; contours?: PptxPathContour[]; fillRule?: "nonzero" | "evenodd"; shadow?: PptxShadowSpec | null; lineEndpoints?: { x1: number; y1: number; x2: number; y2: number } } = {},
): void {
  if (!nodeIntersectsPage(ctx, node)) return;
  if (!opts.lineEndpoints) {
    const rect = nodeSlideRect(ctx, node);
    if (!rect) return;
    ctx.ops.push({
      kind: "shape",
      nodeId: node.id,
      name: node.name,
      shape,
      rect,
      rotation: worldRotation(ctx.doc, node.id),
      fill: opts.fill ?? null,
      stroke: opts.stroke ?? null,
      cornerRadius: opts.cornerRadius ?? ZERO_CORNER_RADIUS,
      ...(opts.contours ? { contours: opts.contours } : {}),
      ...(opts.fillRule ? { fillRule: opts.fillRule } : {}),
      opacity: node.opacity ?? 1,
      shadow: opts.shadow ?? null,
    });
    return;
  }
  // 直线：按画布语义（父坐标系对角线，忽略自身旋转）给端点与包围盒
  const { x1, y1, x2, y2 } = opts.lineEndpoints;
  const localX = (x: number): number => (x - ctx.page.x);
  const localY = (y: number): number => (y - ctx.page.y);
  ctx.ops.push({
    kind: "shape",
    nodeId: node.id,
    name: node.name,
    shape,
    rect: {
      x: roundEmu(ctx.contain.x + Math.min(localX(x1), localX(x2)) * ctx.scale),
      y: roundEmu(ctx.contain.y + Math.min(localY(y1), localY(y2)) * ctx.scale),
      width: Math.max(1, roundEmu(Math.abs(x2 - x1) * ctx.scale)),
      height: Math.max(1, roundEmu(Math.abs(y2 - y1) * ctx.scale)),
    },
    rotation: 0,
    fill: null,
    stroke: opts.stroke ?? null,
    cornerRadius: ZERO_CORNER_RADIUS,
    lineEndpoints: {
      x1: roundEmu(ctx.contain.x + localX(x1) * ctx.scale),
      y1: roundEmu(ctx.contain.y + localY(y1) * ctx.scale),
      x2: roundEmu(ctx.contain.x + localX(x2) * ctx.scale),
      y2: roundEmu(ctx.contain.y + localY(y2) * ctx.scale),
    },
    opacity: node.opacity ?? 1,
    shadow: null,
  });
}

interface ResolvedNodePaints {
  fill?: ResolvedPaint;
  stroke?: ResolvedPaint;
}

/** 只解析该节点类型实际会绘制的填充 / 描边（颜色 Token 按主题落到字面量）。 */
function resolvedPaintsOf(ctx: PageContext, node: DocNode, styled: NodeStyle, theme: ThemeMode): ResolvedNodePaints {
  if (node.type === "group" || node.type === "image") return {};
  if (node.type === "line") {
    return {
      stroke: resolvePaintSpec(ctx.doc, styled.stroke, theme) ?? { type: "solid", color: "#000000" },
    };
  }
  return {
    fill: resolvePaintSpec(ctx.doc, styled.fill, theme),
    stroke: resolvePaintSpec(ctx.doc, styled.stroke, theme),
  };
}

/** 判断节点是否需要整棵子树栅格降级；返回 null 表示可原生展开。 */
function fallbackReasonOf(
  ctx: PageContext,
  node: DocNode,
  styled: NodeStyle,
  effects: EffectSummary,
  paints: ResolvedNodePaints,
): PptxFallbackReason | null {
  const visibleChildren = hasVisibleChildren(ctx.doc, node);
  const effectReason = effectFallbackReason(effects, visibleChildren);
  if (effectReason) return effectReason;
  // 带子节点的单外投影对不上（画布把投影作用在整棵子树上），整棵降级
  if (visibleChildren && effects.anyVisible) return "effect";
  if (isUnsupportedGradient(paints.fill) || isUnsupportedGradient(paints.stroke)) return "gradient-unsupported";
  if ((node.opacity ?? 1) < 1 && visibleChildren) return "opacity-container";
  if (node.clip && CLIP_CONTAINERS.has(node.type) && visibleChildren) {
    if (containerClipOverflows(ctx.doc, node, styled)) return "clip-overflow";
  }
  const isPathLike = node.type === "path" || (node.type === "line" && Boolean(node.vector));
  if (isPathLike && node.vector && !vectorSupported(node.vector)) return "path-unsupported";
  if (node.type === "image" && !node.image) return "other";
  return null;
}

function emitTextNode(ctx: PageContext, node: DocNode, styled: NodeStyle): void {
  const op = textOpOf(ctx, node, styled);
  if (!op) return;
  ctx.ops.push(op);
  if (op.truncated) addFallback(ctx, node, "text-truncated", { rasterized: false });
}

function emitImageNode(ctx: PageContext, node: DocNode, styled: NodeStyle, effects: EffectSummary): void {
  if (!node.image) return;
  if (!nodeIntersectsPage(ctx, node)) return;
  const rect = nodeSlideRect(ctx, node);
  if (!rect) return;
  const ref = node.image;
  ctx.ops.push({
    kind: "image",
    nodeId: node.id,
    name: node.name,
    rect,
    rotation: worldRotation(ctx.doc, node.id),
    opacity: node.opacity ?? 1,
    ...(ref.assetId ? { assetId: ref.assetId } : {}),
    ...(ref.sourceUrl ? { sourceUrl: ref.sourceUrl } : {}),
    cropPx: ref.crop ?? { x: 0, y: 0, width: Math.max(1, ref.naturalWidth), height: Math.max(1, ref.naturalHeight) },
    naturalWidth: ref.naturalWidth,
    naturalHeight: ref.naturalHeight,
    cornerRadius: cornerRadiusOf(styled),
    shadow: nativeShadowOf(effects),
  });
}

function emitLineNode(
  ctx: PageContext,
  node: DocNode,
  styled: NodeStyle,
  paints: ResolvedNodePaints,
  shadow: PptxShadowSpec | null,
): void {
  const strokePaint = resolvedToPaintSpec(paints.stroke) ?? { type: "solid", color: "#000000" };
  if (node.vector) {
    const contours = contoursOfVector(node.vector);
    if (contours.length === 0) return;
    emitShapeLike(ctx, node, styled, "path", {
      fill: null,
      stroke: { paint: strokePaint, widthPx: styled.strokeWidth ?? 1 },
      contours,
      fillRule: node.vector.fillRule,
      shadow,
    });
    return;
  }
  const parent = node.parentId ? ctx.doc.nodes[node.parentId] : undefined;
  const p1 = parentPointToWorld(ctx.doc, parent, node.x, node.y);
  const p2 = parentPointToWorld(ctx.doc, parent, node.x + node.width, node.y + node.height);
  emitShapeLike(ctx, node, styled, "line", {
    stroke: { paint: strokePaint, widthPx: styled.strokeWidth ?? 1 },
    lineEndpoints: { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
  });
}

/** 形状类节点的原生发射（line / path / polygon / ellipse / rect 及容器类）。 */
function emitShapeNode(
  ctx: PageContext,
  node: DocNode,
  styled: NodeStyle,
  paints: ResolvedNodePaints,
  shadow: PptxShadowSpec | null,
): void {
  if (node.type === "line") {
    emitLineNode(ctx, node, styled, paints, shadow);
    return;
  }
  const fillPaint = resolvedToPaintSpec(paints.fill);
  const strokePaint = resolvedToPaintSpec(paints.stroke);
  if (!fillPaint && !strokePaint) return;
  const stroke = strokePaint ? { paint: strokePaint, widthPx: styled.strokeWidth ?? 1 } : null;
  if (node.type === "path") {
    if (!node.vector) return;
    const contours = contoursOfVector(node.vector);
    if (contours.length === 0) return;
    emitShapeLike(ctx, node, styled, "path", {
      fill: fillPaint,
      stroke,
      contours,
      fillRule: node.vector.fillRule,
      shadow,
    });
    return;
  }
  if (node.type === "polygon") {
    emitShapeLike(ctx, node, styled, "path", {
      fill: fillPaint,
      stroke,
      contours: contoursOfPolygon(node),
      fillRule: "nonzero",
      shadow,
    });
    return;
  }
  if (node.type === "ellipse") {
    emitShapeLike(ctx, node, styled, "ellipse", { fill: fillPaint, stroke, shadow });
    return;
  }
  // rect / frame / component / componentSet / instance / slot / star（画布按默认矩形绘制）
  emitShapeLike(ctx, node, styled, "rect", {
    fill: fillPaint,
    stroke,
    cornerRadius: cornerRadiusOf(styled),
    shadow,
  });
}

/** 子节点遍历：蒙版配对与画布一致。 */
function visitChildren(ctx: PageContext, node: DocNode, theme: ThemeMode): void {
  if (node.children.length === 0) return;
  const plan = maskPlan(node.children, (childId) => ctx.doc.nodes[childId]?.isMask === true);
  for (const entry of plan) {
    if (entry.kind === "plain") {
      visitNode(ctx, entry.id, theme);
      continue;
    }
    const mask = ctx.doc.nodes[entry.maskId];
    const target = ctx.doc.nodes[entry.targetId];
    if (!mask || !target || !mask.visible || !target.visible) continue;
    addMaskFallback(ctx, mask, target);
  }
}

function visitNode(ctx: PageContext, id: NodeId, inheritedTheme: ThemeMode): void {
  const node = ctx.doc.nodes[id];
  if (!node || !node.visible) return;
  const theme = node.themeMode ?? inheritedTheme;
  const numeric = resolveNumericStyle(ctx.doc, node.style);
  const styled: NodeStyle = numeric === node.style ? node.style : numeric;
  const effects = summarizeEffects(ctx.doc, styled, theme);
  const paints = resolvedPaintsOf(ctx, node, styled, theme);
  const fallback = fallbackReasonOf(ctx, node, styled, effects, paints);
  if (fallback) {
    addRasterFallbackForNode(ctx, node, fallback);
    return;
  }
  if (node.type === "text") emitTextNode(ctx, node, styled);
  else if (node.type === "image") emitImageNode(ctx, node, styled, effects);
  else if (node.type !== "group") emitShapeNode(ctx, node, styled, paints, nativeShadowOf(effects));
  visitChildren(ctx, node, theme);
}

/**
 * 规划一次可编辑导出：每页背景 + 操作序列 + 降级清单 + 字体清单。
 * `pageIds` 为空或页面找不到时返回空规划；`follow` 在页面尺寸不一致时抛错。
 */
export function planPptxEditable(input: PptxEditablePlanInput): PptxEditablePlan {
  const { doc, pageIds, ratio, measure } = input;
  const embedFonts = Boolean(input.embedFonts);
  const rootTheme: ThemeMode = input.theme ?? doc.defaultTheme ?? "light";
  const safeFonts = new Set((input.safeFonts ?? PPTX_SAFE_FONTS).map((name) => name.toLowerCase()));

  const pages: DocNode[] = [];
  for (const id of pageIds) {
    const node = doc.nodes[id];
    if (node && node.type === "page") pages.push(node);
  }
  if (pages.length === 0) {
    return { pages: [], fallbacks: [], fonts: { used: [], toEmbed: [], fallbackFamilies: [] } };
  }

  const slideSize = slideSizeOf(
    ratio,
    pages.map((page) => ({ width: page.width, height: page.height })),
  );
  if (!slideSize) throw new Error("幻灯片尺寸不可用");

  const pagePlans: PptxPagePlan[] = [];
  const usedFonts: PptxUsedFont[] = [];

  for (const page of pages) {
    const pageSize = { width: page.width, height: page.height };
    const contain = containRect(pageSize, slideSize);
    const scale = contain.width / page.width;
    const pageTheme = page.themeMode ?? rootTheme;
    const ctx: PageContext = {
      doc,
      page,
      pageTheme,
      contain,
      scale,
      measure,
      ops: [],
      fallbacks: [],
      usedFonts,
    };
    const background = planBackground(ctx);
    visitChildren(ctx, page, pageTheme);

    pagePlans.push({
      pageId: page.id,
      pageName: page.name,
      slideSize,
      pageSize,
      contain,
      scale,
      background,
      ops: ctx.ops,
      fallbacks: ctx.fallbacks,
    });
  }

  const uniqueUsed = uniqueBy(usedFonts, (font) => `${font.family.toLowerCase()}|${font.weight}|${font.italic ? 1 : 0}`);
  const toEmbed = embedFonts
    ? uniqueUsed.map<PptxFontCandidate>((font) => ({ ...font, source: fontSourceOf(doc, font.family) }))
    : [];
  const fallbackFamilies = embedFonts
    ? []
    : uniqueBy(
        uniqueUsed.filter((font) => !safeFonts.has(font.family.toLowerCase())).map((font) => ({ family: font.family })),
        (item) => item.family.toLowerCase(),
      ).map((item) => item.family);

  const fallbacks = pagePlans.flatMap((page) => page.fallbacks);
  return {
    pages: pagePlans,
    fallbacks,
    fonts: { used: uniqueUsed, toEmbed, fallbackFamilies },
  };
}

/** 汇总规划结果：预检摘要与导出后 toast 共用。 */
export function summarizePptxPlan(plan: PptxEditablePlan): PptxPlanSummary {
  let nativeCount = 0;
  let rasterCount = 0;
  for (const page of plan.pages) {
    for (const op of page.ops) {
      if (op.kind === "raster") rasterCount += 1;
      else nativeCount += 1;
    }
  }
  return {
    nativeCount,
    rasterCount,
    fallbackEntries: plan.fallbacks,
    fontFallbackFamilies: plan.fonts.fallbackFamilies,
    toEmbed: plan.fonts.toEmbed,
  };
}
