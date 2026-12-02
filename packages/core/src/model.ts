/**
 * 文档模型：扁平节点表 + 树不变量。
 * 详见 docs/architecture.md §3。本包不依赖任何浏览器/DOM API。
 */

import type { VectorPath } from "./vector";
import type { Effect } from "./effects";
import { effectPadding } from "./effects";

export type NodeId = string;
export type PageGroupId = string;

/** 当前文件格式版本：新增字段时 +1，并在 migrate 里补一段迁移。 */
export const CURRENT_FORMAT_VERSION = 14;

/** 节点类型的运行时真源（类型与搜索白名单都从这里取，避免两处手抄）。 */
export const NODE_TYPES = [
  "page",
  "frame",
  "group",
  "rect",
  "ellipse",
  "line",
  "polygon",
  "star",
  "path",
  "text",
  "image",
  "component",
  "componentSet",
  "instance",
  "slot",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

/** 文档根节点允许的类型：页面、主组件、组件集合（ADR-0025 / ADR-0038）。 */
export function isRootNodeType(type: NodeType): boolean {
  return type === "page" || type === "component" || type === "componentSet";
}

/** 纯色引用：Token 或字面量。 */
export interface SolidPaint {
  token?: string;
  value?: string;
}

export type GradientType = "linear" | "radial" | "angular" | "diamond";

/** 渐变的一个色标；颜色只能是纯色（不能再嵌渐变）。 */
export interface GradientStop {
  /** 0–1，相对节点包围盒 */
  offset: number;
  color: SolidPaint;
}

/**
 * 渐变引用：坐标全部相对节点包围盒（0–1），节点移动/缩放/旋转时跟随。
 * `linear` 用 from→to；`radial`/`angular`/`diamond` 用 from 作中心、to 作边界/角度/半宽。
 */
export interface GradientPaint {
  type: GradientType;
  from: { x: number; y: number };
  to: { x: number; y: number };
  focus?: { x: number; y: number };
  stops: GradientStop[];
}

export type Paint = SolidPaint | GradientPaint;

/** 渐变也可以作为 Token 的值（与节点上的 Paint 同形，色标仍是纯色；ADR-0039）。 */
export type GradientValue = GradientPaint;

export function isGradientPaint(paint: Paint | null | undefined): paint is GradientPaint {
  return Boolean(paint && "stops" in paint && Array.isArray((paint as GradientPaint).stops));
}

function isPoint(value: unknown): value is { x: number; y: number } {
  if (!value || typeof value !== "object") return false;
  const point = value as { x?: unknown; y?: unknown };
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/** 运行时校验一个渐变值（Token 值来自文件 / agent，必须挡住脏数据）。 */
export function isGradientValue(value: unknown): value is GradientValue {
  if (!value || typeof value !== "object") return false;
  const gradient = value as Partial<GradientValue>;
  if (gradient.type !== "linear" && gradient.type !== "radial" && gradient.type !== "angular" && gradient.type !== "diamond") {
    return false;
  }
  if (!isPoint(gradient.from) || !isPoint(gradient.to)) return false;
  if (gradient.focus !== undefined && !isPoint(gradient.focus)) return false;
  return Array.isArray(gradient.stops);
}

/** 渐变的深拷贝：同一份值可能被多个节点 / Token 使用，落盘前必须断开引用。 */
export function cloneGradientValue(gradient: GradientValue): GradientValue {
  return {
    type: gradient.type,
    from: { ...gradient.from },
    to: { ...gradient.to },
    ...(gradient.focus ? { focus: { ...gradient.focus } } : {}),
    stops: gradient.stops.map((stop) => ({ ...stop, color: { ...stop.color } })),
  };
}

export function isSolidPaint(paint: Paint | null | undefined): paint is SolidPaint {
  return Boolean(paint) && !isGradientPaint(paint);
}

/** 组件属性定义：从母版图层创建，绑定一个字段。 */
export interface ComponentPropertyDef {
  /** 稳定 id：改名不影响实例上的值 */
  id: string;
  /** 显示名，组件内唯一 */
  name: string;
  type: "text" | "boolean" | "instance";
  /** 绑定的母版节点 id */
  targetMainId: NodeId;
}

/**
 * 组件集合上的枚举变体属性（ADR-0038）。
 * `values` 的顺序只影响 UI 展示；组合键按属性在 `variantProperties` 里的顺序拼接。
 */
export interface VariantPropertyDef {
  id: string;
  name: string;
  values: string[];
}

/** 四角圆角（模型只存四角；统一值是 UI 快捷）。 */
export interface CornerRadius {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export const ZERO_CORNER_RADIUS: CornerRadius = {
  topLeft: 0,
  topRight: 0,
  bottomRight: 0,
  bottomLeft: 0,
};

/** 逐角圆角 Token 引用：只记录绑定的角，未绑定的角继续用 `cornerRadius` 字面量。 */
export type CornerRadiusTokens = Partial<Record<keyof CornerRadius, string>>;

/** 行高：auto 用 TEXT_LINE_HEIGHT；percent 以字号为基准。 */
export type LineHeightUnit = "auto" | "px" | "percent";
export type LetterSpacingUnit = "px" | "percent";
export type TextAlign = "left" | "center" | "right" | "justify";
export type TextVerticalAlign = "top" | "middle" | "bottom";
export type TextCase = "none" | "upper" | "lower" | "title";
export type TextDecoration = "none" | "underline" | "strikethrough";
export type FontStyle = "normal" | "italic";

export interface NodeStyle {
  fill?: Paint | null;
  stroke?: Paint;
  strokeWidth?: number;
  cornerRadius?: CornerRadius;
  /** 数值 Token 引用（读时解析；缺失/类型不对时回退到对应字面量） */
  strokeWidthToken?: string;
  cornerRadiusTokens?: CornerRadiusTokens;
  fontSize?: number;
  fontSizeToken?: string;
  fontFamily?: string;
  fontWeight?: number;
  fontStyle?: FontStyle;
  lineHeight?: number;
  lineHeightToken?: string;
  lineHeightUnit?: LineHeightUnit;
  letterSpacing?: number;
  letterSpacingToken?: string;
  letterSpacingUnit?: LetterSpacingUnit;
  paragraphSpacing?: number;
  paragraphSpacingToken?: string;
  textAlign?: TextAlign;
  textVerticalAlign?: TextVerticalAlign;
  textCase?: TextCase;
  textDecoration?: TextDecoration;
  /** 节点效果（有序，整体替换）：投影 / 内阴影 / 图层模糊 / 背景模糊 */
  effects?: Effect[];
}

/** 四边内边距：模型只存四边；统一值是 UI 快捷。 */
export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_PADDING: Padding = { top: 0, right: 0, bottom: 0, left: 0 };

/** 逐边内边距 Token 引用：只记录绑定的边，未绑定的边继续用 `padding` 字面量。 */
export type PaddingTokens = Partial<Record<keyof Padding, string>>;

export type MainAlign = "start" | "center" | "end" | "space-between";
export type CrossAlign = "start" | "center" | "end" | "stretch";
export type AlignContent = "start" | "center" | "end" | "space-between" | "stretch";

export interface LayoutSpec {
  direction: "horizontal" | "vertical";
  gap: number;
  padding: Padding;
  /** 数值 Token 引用（读时解析；缺失时回退到 gap / crossGap / padding 字面量） */
  gapToken?: string;
  crossGapToken?: string;
  paddingTokens?: PaddingTokens;
  mainAlign: MainAlign;
  crossAlign: CrossAlign;
  wrap: boolean;
  crossGap: number;
  alignContent: AlignContent;
}

/** 子项在父布局中的尺寸行为。 */
export type LayoutSizing = "fixed" | "hug" | "fill";
/** 文本尺寸模式。 */
export type TextAutoResize = "auto-width" | "auto-height" | "fixed";
export type ListType = "none" | "bulleted" | "numbered";

/** 页面在演示模式里的滚动方向；只影响演示，不影响编辑画布。 */
export type ScrollDirection = "none" | "vertical" | "horizontal";

/** 原型链接的触发方式（v1 只有点击）。 */
export type InteractionTrigger = "click";
/** 链接动作：跳到目标页面，或返回上一屏。 */
export type InteractionAction = "navigate" | "back";
/** 两屏之间的切换方式。 */
export type TransitionType = "instant" | "dissolve";

export interface InteractionTransition {
  type: TransitionType;
  /** 毫秒；instant 恒为 0，dissolve 夹到 60–2000 */
  durationMs: number;
}

/**
 * 原型链接：「点这里 → 跳到某页面 / 返回上一屏」。
 * 数组是整组替换语义（与 style 同纪律），写入时先展开旧数组再改。
 */
export interface Interaction {
  id: string;
  trigger: InteractionTrigger;
  action: InteractionAction;
  /** 仅 action === "navigate" 使用；"back" 忽略 */
  targetId?: NodeId;
  transition: InteractionTransition;
}

/**
 * 字段级覆盖：style 允许只覆盖子字段（如 fill），其余字段按 DocNode 的形状给。
 * 同步时先展开母版值，再叠加覆盖。
 */
export type NodeOverride = Omit<Partial<DocNode>, "style"> & { style?: Partial<NodeStyle> };

/**
 * 图片引用，两种来源：
 *
 * - `assetId`：位图字节存在 `.sqraft` 的 `assets/` 里（按内容哈希命名），文件自包含；
 * - `sourceUrl`：远程地址，字节**不进文件**，按 URL 缓存在本机（ADR-0027）。
 *   抓取是懒的，因此首次加载前 `naturalWidth / naturalHeight` 为 0（尺寸未知，
 *   渲染时用解码结果补齐），`crop` 缺省表示整张图。
 *
 * `crop` 是**原图像素坐标**下的可见区域，缺省等于整张图。
 */
export interface ImageRef {
  assetId?: string;
  sourceUrl?: string;
  naturalWidth: number;
  naturalHeight: number;
  crop?: Rect;
}

/** 是否为链接（远程）图片：字节不在文件里。 */
export function isLinkedImage(ref: ImageRef | undefined): boolean {
  return Boolean(ref?.sourceUrl);
}

export interface DocNode {
  id: NodeId;
  type: NodeType;
  name: string;
  parentId: NodeId | null;
  children: NodeId[];
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** 0–1；按层叠（祖先 × 自身）生效 */
  opacity: number;
  visible: boolean;
  locked: boolean;
  /** 仅 frame/component：裁剪子节点到圆角边界 */
  clip: boolean;
  /** 自身在父自动布局里的尺寸行为（仅作子项时有意义） */
  layoutSizingW?: LayoutSizing;
  layoutSizingH?: LayoutSizing;
  layoutMinW?: number;
  layoutMinH?: number;
  layoutMaxW?: number;
  layoutMaxH?: number;
  /** 绝对定位：退出父布局排布，X/Y 相对容器左上角 */
  layoutAbsolute?: boolean;
  text?: string;
  /** 文本尺寸模式；缺省按 auto-width */
  textAutoResize?: TextAutoResize;
  /** 文本列表类型（整段） */
  listType?: ListType;
  /** fixed 高度下是否截断并显示省略号 */
  truncate?: boolean;
  /** instance → 主组件 id */
  componentId?: NodeId;
  /** 自动布局：仅 frame 可持有（自动布局的唯一宿主） */
  layout?: LayoutSpec;
  /** 矢量路径：仅 path 使用；锚点本地坐标，手柄为相对偏移 */
  vector?: VectorPath;
  /** 多边形边数：仅 polygon 使用，3–12（顶点由包围盒推导） */
  sides?: number;
  /** 组件接口定义：仅 component 使用 */
  propertyDefs?: ComponentPropertyDef[];
  /** 变体属性定义：仅 componentSet 使用（ADR-0038） */
  variantProperties?: VariantPropertyDef[];
  /** 组合键（属性顺序、值以 \u001f 连接）→ 变体组件 id；仅 componentSet 使用 */
  variantMap?: Record<string, NodeId>;
  /** 实例属性值：propId → 值（仅 instance） */
  propValues?: Record<string, string | boolean | NodeId>;
  /** 实例覆盖：mainId → 字段补丁（仅 instance） */
  overrides?: Record<NodeId, NodeOverride>;
  /** 实例内部节点指向的母版节点 id；实例根指向 componentId */
  mainId?: NodeId;
  /** 插槽：仅实例侧的 slot 使用，表示默认内容已被用户内容替换 */
  slotFilled?: boolean;
  /** 图片：仅 image 使用 */
  image?: ImageRef;
  /** 作为蒙版：遮罩同一父级里它上方相邻的兄弟（Figma 语义） */
  isMask?: boolean;
  /** 参考线：仅 page 使用，页面本地坐标（页面左上角为原点） */
  guides?: { x: number[]; y: number[] };
  /** 所属页面分组：仅 page 使用，缺省表示未分组 */
  groupId?: PageGroupId;
  /** 主题覆盖：仅 page / frame 可带，缺省即继承（ADR-0042） */
  themeMode?: ThemeMode;
  /** 演示模式的滚动方向：仅 page 使用，缺省 none */
  scrollDirection?: ScrollDirection;
  /** 原型链接：只有页面子树里的节点可以持有（见 interaction.ts） */
  interactions?: Interaction[];
  /**
   * 页面背景图：图片盖在背景色之上，不参与命中与图层树。
   * 尺寸以解码后的位图为准；`natural*` 只为兼容旧文件保留（新写入不再生成）。
   */
  backgroundImage?: {
    assetId: string;
    naturalWidth?: number;
    naturalHeight?: number;
    fit: "cover" | "contain" | "tile";
  };
  style: NodeStyle;
}

/** Token 类型：颜色、数值、渐变（ADR-0039）。 */
export type TokenType = "color" | "number" | "gradient";

/** Token 主题模式：v1 只有浅色 / 深色；键是字符串，为将来的第二条轴留位（ADR-0042）。 */
export type ThemeMode = "light" | "dark";

/** 同类型 Token 别名：运行时解析，写入时不展开。 */
export interface TokenAlias {
  alias: string;
}

/** Token 的一个取值：颜色字符串、数值、渐变，或指向同类型 Token 的别名。 */
export type TokenValue = string | number | GradientValue | TokenAlias;

export interface TokenEntry {
  type: TokenType;
  /** `light` 必填；`dark` 缺省即与 `light` 同值。数值 Token 只允许 `light`。 */
  values: { light: TokenValue; dark?: TokenValue };
}

/** 别名链上限：成环或超深一律按断链处理（ADR-0042）。 */
export const MAX_TOKEN_ALIAS_DEPTH = 8;

export function isTokenAlias(value: unknown): value is TokenAlias {
  return Boolean(value) && typeof value === "object" && typeof (value as { alias?: unknown }).alias === "string";
}

/** 某个模式下 Token 的原始取值（可能是别名对象）；`dark` 缺省回退 `light`。 */
export function tokenValueOf(entry: TokenEntry | undefined, mode: ThemeMode = "light"): TokenValue | undefined {
  const values = entry?.values;
  // 手改坏或半迁移的文件可能没有 values：按"没有值"处理，由调用方走回退 / 洋红
  if (!values) return undefined;
  return values[mode] ?? values.light;
}

/**
 * 条目的两列取值，兼容半迁移 / 手改坏的条目：没有 `values` 时回落到旧的单值 `value`。
 *
 * 读路径用 `tokenValueOf`（拿不到就当没有，画洋红）；**写路径**要用这个——
 * 撤销一个删除、改一条坏条目都必须能把原值原样写回去，不能因为缺 `values` 抛 TypeError。
 */
export function tokenColumnsOf(entry: TokenEntry | undefined): { light?: TokenValue; dark?: TokenValue } {
  if (!entry) return {};
  if (entry.values) return entry.values;
  const legacy = (entry as unknown as { value?: TokenValue }).value;
  return legacy === undefined ? {} : { light: legacy };
}

/** 别名解析结果：调用方据此决定画洋红还是正常渲染。 */
export type TokenResolution =
  | { kind: "value"; value: Exclude<TokenValue, TokenAlias>; entry: TokenEntry; via: string[] }
  | { kind: "missing"; at: string; chain: string[] }
  | { kind: "cycle"; chain: string[] }
  | { kind: "type"; expected: TokenType; found: TokenType };

/**
 * 沿别名链解析一个 Token 的取值。
 *
 * `expected` 给定时，链上每一层都必须是该类型；成环、超过 `MAX_TOKEN_ALIAS_DEPTH`
 * 或目标不存在都不抛错——渲染要能画出洋红并让诊断报告问题，而不是崩掉。
 */
export function resolveTokenValue(
  state: DocState,
  path: string,
  mode: ThemeMode = "light",
  expected?: TokenType,
): TokenResolution {
  const chain: string[] = [];
  let current = path;
  for (let depth = 0; depth <= MAX_TOKEN_ALIAS_DEPTH; depth += 1) {
    if (chain.includes(current)) return { kind: "cycle", chain: [...chain, current] };
    const entry = state.tokens[current];
    if (!entry) return { kind: "missing", at: current, chain };
    if (expected && entry.type !== expected) return { kind: "type", expected, found: entry.type };
    const value = tokenValueOf(entry, mode);
    chain.push(current);
    if (value === undefined) return { kind: "missing", at: current, chain };
    if (!isTokenAlias(value)) {
      return { kind: "value", value: value as Exclude<TokenValue, TokenAlias>, entry, via: chain };
    }
    current = value.alias;
  }
  // 超过 8 层：与成环同样处理
  return { kind: "cycle", chain };
}

/** 文档里引用的一份字体（字节在 `.sqraft` 的 `fonts/` 里，按内容哈希命名）。 */
export interface FontEntry {
  assetId: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
  mime: string;
}

/** 页面分组：逻辑归组画板（用于版本归档、多端布局隔离等场景）。 */
export interface PageGroup {
  id: PageGroupId;
  name: string;
  /** 标签色（可选，用于左栏色点与画布分区框） */
  color?: string;
  /** 是否可见：缺省 true；false 时组内所有页面不渲染也不参与命中 */
  visible?: boolean;
  /** 是否锁定：缺省 false；true 时组内页面及子节点不可编辑 */
  locked?: boolean;
  /** 组内新建页面的默认尺寸（例如 iPad 分组 1024×1366） */
  defaultPageSize?: { width: number; height: number };
  /** 预留扩展元信息（如版本说明、tag、来源分组 id） */
  meta?: Record<string, string>;
}

export interface DocState {
  version: number;
  /** 文件格式版本；旧文件缺省按 1 处理 */
  formatVersion?: number;
  rootIds: NodeId[];
  nodes: Record<NodeId, DocNode>;
  /** 页面分组列表（有序，缺省为空） */
  pageGroups?: PageGroup[];
  /** Token 表：key 形如 "color/primary"（单一取值，无模式） */
  /** Token 表：key 形如 "color/primary"；取值按主题模式分列（ADR-0042） */
  tokens: Record<string, TokenEntry>;
  /** 字体表：导入并嵌入文档的字体（缺省为空） */
  fonts?: FontEntry[];
  /**
   * Token 严格模式（ADR-0035）：开启后 agent 写字面量颜色被拒，只给建议不自动改。
   * 缺省 false = 保持 ADR-0024 的宽松行为；只约束 MCP 写入，不拦 UI 手选色。
   */
  strictTokens?: boolean;
  /** 文档默认主题（ADR-0042）：颜色 Token 缺省解析用的模式，缺省 light */
  defaultTheme?: ThemeMode;
}

let idCounter = 0;
export function newId(): NodeId {
  idCounter += 1;
  return `n_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function newGroupId(): PageGroupId {
  idCounter += 1;
  return `g_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function createNode(type: NodeType, patch: Partial<DocNode> = {}): DocNode {
  const container = type === "frame" || type === "component" || type === "componentSet";
  return {
    id: newId(),
    type,
    name: type,
    parentId: null,
    children: [],
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    // 新画板/组件默认裁剪内容；实例在物化时继承母版
    clip: container,
    layoutSizingW: "fixed",
    layoutSizingH: "fixed",
    textAutoResize: type === "text" ? "auto-width" : undefined,
    listType: type === "text" ? "none" : undefined,
    style: {},
    ...patch,
  };
}

/** 文本行高倍数：渲染器与 UI 测量共用，保证行内编辑与画布一致。 */
export const TEXT_LINE_HEIGHT = 1.4;

export const DEFAULT_PAGE_WIDTH = 1440;
export const DEFAULT_PAGE_HEIGHT = 1024;
/** 页面自由摆放时的新建间距 */
export const PAGE_GAP = 160;

/**
 * 空文档：没有页面、没有 Token。
 * 设计系统与页面都由用户（或 agent）自己建，编辑器不替用户做决定。
 */
export function createEmptyDoc(): DocState {
  return {
    version: 1,
    formatVersion: CURRENT_FORMAT_VERSION,
    rootIds: [],
    nodes: {},
    pageGroups: [],
    tokens: {},
    strictTokens: false,
    defaultTheme: "light",
  };
}

/** 带一个默认页面的文档：测试与"新建页面"共用，不代表编辑器会给新文件预置页面。 */
export function createDocWithPage(name = "页面 1"): DocState {
  const doc = createEmptyDoc();
  const page = createNode("page", {
    name,
    x: 0,
    y: 0,
    width: DEFAULT_PAGE_WIDTH,
    height: DEFAULT_PAGE_HEIGHT,
  });
  doc.rootIds.push(page.id);
  doc.nodes[page.id] = page;
  return doc;
}

/**
 * 解析纯色 Paint → 具体 CSS 值；渐变（含渐变 Token）返回 undefined（用 resolvePaintSpec 拿完整描述）。
 * `mode` 决定读 Token 的哪一列；别名链在这里展开。
 */
export function resolvePaint(
  state: DocState,
  paint: Paint | null | undefined,
  mode: ThemeMode = "light",
): string | undefined {
  if (!paint || isGradientPaint(paint)) return undefined;
  if (paint.token) {
    const resolved = resolveTokenValue(state, paint.token, mode);
    if (resolved.kind !== "value") return "#ff00ff"; // 缺失 / 断链 / 环用洋红示警
    // 渐变 Token 没有单一颜色，交给 resolvePaintSpec；数值 Token 塞进填充同样是脏数据
    if (resolved.entry.type === "gradient") return undefined;
    if (resolved.entry.type !== "color" || typeof resolved.value !== "string") return "#ff00ff";
    return resolved.value;
  }
  return paint.value;
}

export interface ResolvedGradientStop {
  offset: number;
  color: string;
}

export interface ResolvedGradient {
  type: GradientType;
  from: { x: number; y: number };
  to: { x: number; y: number };
  focus?: { x: number; y: number };
  stops: ResolvedGradientStop[];
}

export type ResolvedPaint =
  | { type: "solid"; color: string }
  | { type: "gradient"; gradient: ResolvedGradient };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

/** 把 Paint 解析成后端可绘制的东西：纯色字符串或已解析 stop 的渐变。 */
export function resolvePaintSpec(
  state: DocState,
  paint: Paint | null | undefined,
  mode: ThemeMode = "light",
): ResolvedPaint | undefined {
  if (!paint) return undefined;
  if (isGradientPaint(paint)) {
    const gradient = resolveGradient(state, paint, mode);
    return gradient ? { type: "gradient", gradient } : undefined;
  }
  if (paint.token) {
    const resolved = resolveTokenValue(state, paint.token, mode);
    if (resolved.kind !== "value") return { type: "solid", color: "#ff00ff" };
    if (resolved.entry.type === "gradient") {
      // Token 值可能来自手改的文件：形状不合法时与"缺失"同样处理
      if (!isGradientValue(resolved.value)) return { type: "solid", color: "#ff00ff" };
      const gradient = resolveGradient(state, resolved.value, mode);
      return gradient ? { type: "gradient", gradient } : { type: "solid", color: "#ff00ff" };
    }
    // 数值 Token 用在填充上：洋红示警（诊断给出 TOKEN_TYPE）
    if (resolved.entry.type !== "color") return { type: "solid", color: "#ff00ff" };
    return { type: "solid", color: String(resolved.value) };
  }
  return paint.value ? { type: "solid", color: paint.value } : undefined;
}

/** 渐变 → 解析后的描述；色标不足 2 个返回 undefined。 */
export function resolveGradient(
  state: DocState,
  gradient: GradientValue,
  mode: ThemeMode = "light",
): ResolvedGradient | undefined {
  const stops: ResolvedGradientStop[] = [];
  for (const stop of gradient.stops) {
    if (!stop || typeof stop.offset !== "number") continue;
    const color = resolvePaint(state, stop.color, mode);
    if (!color) continue;
    stops.push({ offset: clamp01(stop.offset), color });
  }
  if (stops.length < 2) return undefined;
  stops.sort((a, b) => a.offset - b.offset);
  return {
    type: gradient.type,
    from: { x: gradient.from.x, y: gradient.from.y },
    to: { x: gradient.to.x, y: gradient.to.y },
    ...(gradient.focus ? { focus: { x: gradient.focus.x, y: gradient.focus.y } } : {}),
    stops,
  };
}

/** 子树前序遍历（含自身）。 */
export function walkSubtree(state: DocState, id: NodeId, visit: (n: DocNode) => void): void {
  const node = state.nodes[id];
  if (!node) return;
  visit(node);
  for (const c of node.children) walkSubtree(state, c, visit);
}

export function firstPageId(state: DocState): NodeId | null {
  return state.rootIds.find((id) => state.nodes[id]?.type === "page") ?? null;
}

/**
 * 文档全部页面。
 *
 * `rootIds` 是"根节点列表"：页面与主组件都放在根上（主组件不属于任何页面，
 * 见 ADR-0025），所以这里必须按类型过滤。
 */
export function getPages(state: DocState): DocNode[] {
  return state.rootIds.map((id) => state.nodes[id]).filter((n) => n?.type === "page");
}

/** 文档全部主组件（根级节点）。 */
export function getRootComponents(state: DocState): DocNode[] {
  return state.rootIds.map((id) => state.nodes[id]).filter((n) => n?.type === "component");
}

/** 组件区的左上角：页面整体包围盒下方 + 间距；没有页面时退回原点。 */
export function componentAreaOrigin(state: DocState): { x: number; y: number } {
  const pages = getPages(state);
  if (pages.length === 0) return { x: 0, y: 0 };
  const left = Math.min(...pages.map((p) => p.x));
  const bottom = Math.max(...pages.map((p) => p.y + p.height));
  return { x: left, y: bottom + PAGE_GAP };
}

/** 新建主组件的落点：组件区单行横排，排到已有母版/组件集合最右侧之后再留一个间距。 */
export function nextComponentPosition(state: DocState): { x: number; y: number } {
  const origin = componentAreaOrigin(state);
  const roots = state.rootIds
    .map((id) => state.nodes[id])
    .filter((node) => node?.type === "component" || node?.type === "componentSet");
  if (roots.length === 0) return origin;
  return { x: Math.max(...roots.map((c) => c.x + c.width)) + PAGE_GAP, y: origin.y };
}

/** 生成不重复的页面默认名："页面 N"；界面可传本地化前缀。 */
export function nextPageName(state: DocState, prefix = "页面"): string {
  const used = new Set(getPages(state).map((p) => p.name));
  let n = getPages(state).length + 1;
  while (used.has(`${prefix} ${n}`)) n += 1;
  return `${prefix} ${n}`;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 多个矩形的并集包围盒；空数组返回 null（避免 Math.min() 得到 Infinity）。 */
export function unionRects(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.width);
    y2 = Math.max(y2, r.y + r.height);
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** 节点在画布世界坐标中的包围盒（累加祖先偏移，忽略旋转）。 */
export function worldRect(state: DocState, id: NodeId): Rect | null {
  const node = state.nodes[id];
  if (!node) return null;
  const chain: DocNode[] = [];
  let cur: DocNode | undefined = node;
  while (cur) {
    chain.push(cur);
    cur = cur.parentId ? state.nodes[cur.parentId] : undefined;
  }
  let x = 0;
  let y = 0;
  for (let i = chain.length - 1; i >= 0; i--) {
    x += chain[i].x;
    y += chain[i].y;
  }
  return { x, y, width: node.width, height: node.height };
}

/** 节点的累计旋转角（自身 + 祖先，度数）。 */
export function worldRotation(state: DocState, id: NodeId): number {
  let angle = 0;
  let cur: DocNode | undefined = state.nodes[id];
  while (cur) {
    angle += cur.rotation || 0;
    cur = cur.parentId ? state.nodes[cur.parentId] : undefined;
  }
  return angle;
}

export interface WorldPoint {
  x: number;
  y: number;
}

export interface QuadGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 节点在画布世界坐标中的旋转四边形（左上、右上、右下、左下）。
 * `geometry` 可覆盖节点自身的局部矩形（缩放预览用），祖先变换照常累加。
 * 命中与选中框用它；页面吸附等只需要轴对齐包围盒的地方继续用 worldRect。
 */
export function worldQuad(state: DocState, id: NodeId, geometry?: QuadGeometry): WorldPoint[] | null {
  const node = state.nodes[id];
  if (!node) return null;
  const chain: DocNode[] = [];
  let cur: DocNode | undefined = node;
  while (cur) {
    chain.push(cur);
    cur = cur.parentId ? state.nodes[cur.parentId] : undefined;
  }
  const base = geometry ?? { x: node.x, y: node.y, width: node.width, height: node.height };
  // 从节点本地坐标开始，逐层（自身 → 祖先）变换到父坐标系
  let points: WorldPoint[] = [
    { x: 0, y: 0 },
    { x: base.width, y: 0 },
    { x: base.width, y: base.height },
    { x: 0, y: base.height },
  ];
  for (let i = 0; i < chain.length; i++) {
    const n = chain[i];
    const gx = i === 0 ? base.x : n.x;
    const gy = i === 0 ? base.y : n.y;
    const gw = i === 0 ? base.width : n.width;
    const gh = i === 0 ? base.height : n.height;
    const angle = ((n.rotation || 0) * Math.PI) / 180;
    const cx = gx + gw / 2;
    const cy = gy + gh / 2;
    points = points.map((p) => {
      const px = p.x + gx;
      const py = p.y + gy;
      if (!angle) return { x: px, y: py };
      const dx = px - cx;
      const dy = py - cy;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
    });
  }
  return points;
}

/**
 * 节点整棵子树在页面坐标系里的绘制包围盒，并入每个节点自身的效果外扩。
 * 供「组隔离」的离屏层定尺寸：旋转按外接框算，略大于实际，宁大勿裁。
 */
export function subtreeWorldBounds(state: DocState, id: NodeId): Rect | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  walkSubtree(state, id, (n) => {
    const quad = worldQuad(state, n.id);
    if (!quad) return;
    // 描边有一半压在形状外：取景不算进来就会被裁掉（导出选区、离屏层同理）。
    const pad = effectPadding(n.style.effects) + Math.max(0, n.style.strokeWidth ?? 0) / 2;
    for (const p of quad) {
      if (p.x - pad < minX) minX = p.x - pad;
      if (p.y - pad < minY) minY = p.y - pad;
      if (p.x + pad > maxX) maxX = p.x + pad;
      if (p.y + pad > maxY) maxY = p.y + pad;
    }
  });
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/** 图片的完整裁切区域（原图像素）。 */
export function fullImageCrop(ref: Pick<ImageRef, "naturalWidth" | "naturalHeight">): Rect {
  return {
    x: 0,
    y: 0,
    width: Math.max(1, ref.naturalWidth),
    height: Math.max(1, ref.naturalHeight),
  };
}

/**
 * 蒙版的绘制计划：`isMask` 的节点不单独出现，它用自己的形状裁掉**后一位**兄弟
 * （绘制顺序 = 从下往上，所以"后一位"就是视觉上盖在它上面的那一层，Figma 语义）。
 *
 * 放在 core 是为了能被测试覆盖：渲染器只按计划派发，不自己推配对规则。
 * 末尾没有兄弟的蒙版被忽略（与 Figma 一致：没有可遮罩的图层就不显示）。
 */
export type MaskPlanEntry =
  | { kind: "plain"; id: NodeId }
  | { kind: "masked"; maskId: NodeId; targetId: NodeId };

export function maskPlan(children: readonly NodeId[], isMask: (id: NodeId) => boolean): MaskPlanEntry[] {
  const out: MaskPlanEntry[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const id = children[i];
    if (isMask(id)) {
      const targetId = children[i + 1];
      // 没有兄弟：蒙版本身不画，也不消耗后面的节点
      if (targetId !== undefined) {
        out.push({ kind: "masked", maskId: id, targetId });
        i += 1;
      }
      continue;
    }
    out.push({ kind: "plain", id });
  }
  return out;
}

/**
 * 图片节点当前的裁切区域：缺省等于整图，越界/过小时夹回图片范围。
 * 渲染与命中都用它，避免历史文档里的脏值把图拉到画布外。
 *
 * 链接图在首次抓取前不知道原始尺寸（`naturalWidth = 0`），此时若调用方给了
 * 已解码的图（`resolved`），就用它的真实尺寸作为整图范围；两者都没有才退化成 1×1。
 */
export function imageCropOf(node: DocNode, resolved?: { width: number; height: number }): Rect {
  const ref = node.image;
  if (!ref) return { x: 0, y: 0, width: 1, height: 1 };
  const known = ref.naturalWidth > 0 && ref.naturalHeight > 0;
  const full = known || !resolved
    ? fullImageCrop(ref)
    : { x: 0, y: 0, width: Math.max(1, resolved.width), height: Math.max(1, resolved.height) };
  const crop = ref.crop ?? full;

  const width = Math.max(1, Math.min(crop.width, full.width));
  const height = Math.max(1, Math.min(crop.height, full.height));
  return {
    x: Math.max(0, Math.min(crop.x, full.width - width)),
    y: Math.max(0, Math.min(crop.y, full.height - height)),
    width,
    height,
  };
}

/** 四角圆角归一化：缺省视为 0。 */
export function cornerRadiusOf(style: NodeStyle | undefined): CornerRadius {
  return style?.cornerRadius ?? ZERO_CORNER_RADIUS;
}

/** 四边 padding 归一化：缺省视为 0。 */
export function paddingOf(spec: LayoutSpec | undefined): Padding {
  return spec?.padding ?? ZERO_PADDING;
}

/** 自动布局默认值（新建容器或添加布局时使用）。 */
export function createLayoutSpec(patch: Partial<LayoutSpec> = {}): LayoutSpec {
  return {
    direction: "vertical",
    gap: 0,
    padding: { ...ZERO_PADDING },
    mainAlign: "start",
    crossAlign: "start",
    wrap: false,
    crossGap: 0,
    alignContent: "start",
    ...patch,
  };
}

/** 新建容器的默认自动布局：纵向、gap 10、四边 padding 10（对齐 Figma 开启自动布局的默认值）。 */
export function defaultLayoutSpec(): LayoutSpec {
  return createLayoutSpec({
    direction: "vertical",
    gap: 10,
    padding: { top: 10, right: 10, bottom: 10, left: 10 },
  });
}

/**
 * 新建容器的默认布局：只用于“从工具栏 / AI 新建”的入口。
 * 由既有节点转成的组件、实例物化、历史文档迁移都保持原几何，不套默认布局。
 */
export function defaultLayoutFor(type: NodeType): LayoutSpec | undefined {
  return type === "frame" || type === "component" ? defaultLayoutSpec() : undefined;
}

/** 新建页面的摆放位置：最右侧页面之右，与首屏顶部对齐。 */
export function nextPagePosition(state: DocState): { x: number; y: number } {
  const pages = getPages(state);
  if (pages.length === 0) return { x: 0, y: 0 };
  const right = Math.max(...pages.map((p) => p.x + p.width));
  const top = Math.min(...pages.map((p) => p.y));
  return { x: right + PAGE_GAP, y: top };
}
