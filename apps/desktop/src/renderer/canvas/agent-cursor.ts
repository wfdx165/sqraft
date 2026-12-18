/**
 * Agent 光标：外部 MCP 调用在画布上的“在场感”动画（纯 UI 叠加层，不进文档 / 撤销 / 导出）。
 *
 * - 写调用：飞到改动节点并集中心 → 点击涟漪 → 停一会儿淡出；
 * - 读调用（有落点）：飞到目标 → 扫视环；
 * - 无落点（纯数据 / 无结果的搜索 / 没改画布的写操作）：原地探头脉冲。
 *
 * 状态和 `agentActivity`、`vp` 一样放普通可变对象，不进 Vue 响应式：画布热路径每帧直接读，
 * 需要重绘时由 CanvasView 的循环按 `agentCursorRate` 调 `markDirty`。
 */
import { unionRects, worldRect, type DocState, type NodeId, type Rect } from "@sqraft/core";
import { worldToScreen, type Viewport } from "@sqraft/render";
import { innermostNodes, markRects } from "./agent-activity";

/** 与 agent 描边同色系：一眼能认出是“Agent 的”而不是系统指针 */
export const CURSOR_ACCENT_RGB = "14, 165, 233";
/** 飞行时长（缓出）；共识 350–500ms */
export const CURSOR_FLY_MS = 400;
/** 写 / 读调用落地后的停留时长（含落地手势），随后淡出 */
export const CURSOR_HOLD_MS = 3000;
/** 无落点脉冲的停留时长 */
export const CURSOR_PULSE_HOLD_MS = 1800;
/** 淡出时长 */
export const CURSOR_FADE_MS = 450;
/** 写调用落地涟漪的时长 */
export const CURSOR_RIPPLE_MS = 520;
/** 读调用扫视环的时长 */
export const CURSOR_SCAN_MS = 900;
/** 首次入场的视口右下角边距（CSS px） */
const ENTRY_MARGIN_PX = 48;
/** 判定“目标完整可见”时留给视口边缘的余量（CSS px） */
const VIEW_EDGE_MARGIN_PX = 24;
/** 镜头跟随重新取景时留给视口边缘的总余量（CSS px，与 focusBounds 的 180 同量级） */
const CAMERA_FIT_PADDING_PX = 160;

export type AgentCursorMode = "write" | "read" | "pulse";

export interface AgentCursorTarget {
  /** 光标落点（世界坐标） */
  point: { x: number; y: number };
  /** 用于镜头跟随判定的目标包围盒（世界坐标） */
  rect: Rect;
}

export interface AgentCursorCue {
  mode: AgentCursorMode;
  /** 客户端身份（已去掉会话序号），显示在名牌上 */
  label: string;
  /** 画布落点；pulse 模式不需要 */
  target?: AgentCursorTarget | null;
}

interface CursorAnim {
  mode: AgentCursorMode;
  label: string;
  target: { x: number; y: number } | null;
  /** 起飞位置（CSS px）；飞行期间相机移动不改起点，只追目标 */
  fromX: number;
  fromY: number;
  start: number;
  flyMs: number;
  holdMs: number;
}

export const agentCursor = {
  anim: null as CursorAnim | null,
  /** 上一次停留的屏幕位置（CSS px）：淡出后保留，下次从这里起飞；null = 从未出现，从视口右下角入场 */
  rest: null as { x: number; y: number } | null,
};

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuad(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

function flightPath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { from, control: from, to };
  // 轻微弧线：固定朝行进方向左侧偏，幅度随距离增长并封顶
  const arc = Math.min(56, dist * 0.12);
  const nx = dy / dist;
  const ny = -dx / dist;
  return {
    from,
    control: { x: (from.x + to.x) / 2 + nx * arc, y: (from.y + to.y) / 2 + ny * arc },
    to,
  };
}

function bezierPoint(
  from: { x: number; y: number },
  control: { x: number; y: number },
  to: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const u = 1 - t;
  return {
    x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
    y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
  };
}

/** 首次入场位：视口右下角内侧 */
export function cursorEntryPoint(vp: Viewport): { x: number; y: number } {
  return { x: Math.max(24, vp.width - ENTRY_MARGIN_PX), y: Math.max(24, vp.height - ENTRY_MARGIN_PX) };
}

interface AnimTiming {
  arrivedAt: number;
  holdEnd: number;
  end: number;
}

function timingOf(anim: CursorAnim): AnimTiming {
  const arrivedAt = anim.start + anim.flyMs;
  const holdEnd = arrivedAt + anim.holdMs;
  return { arrivedAt, holdEnd, end: holdEnd + CURSOR_FADE_MS };
}

/** 光标在 `now` 的屏幕位置（不含绘制用的上下浮动）；已结束或没有动画时返回 null。 */
export function cursorScreenAt(now: number, vp: Viewport): { x: number; y: number } | null {
  const anim = agentCursor.anim;
  if (!anim) return null;
  const { arrivedAt, end } = timingOf(anim);
  if (now >= end) return null;
  if (anim.mode !== "pulse" && anim.target) {
    const anchor = worldToScreen(vp, anim.target.x, anim.target.y);
    if (now < arrivedAt && anim.flyMs > 0) {
      const t = easeOutCubic(clamp01((now - anim.start) / anim.flyMs));
      const path = flightPath({ x: anim.fromX, y: anim.fromY }, anchor);
      return bezierPoint(path.from, path.control, path.to, t);
    }
    return anchor;
  }
  return { x: anim.fromX, y: anim.fromY };
}

/** 立刻开始播一次光标动画（替换进行中的那次：从当前位置继续飞）。 */
export function beginAgentCursor(cue: AgentCursorCue, vp: Viewport, now = performance.now()): void {
  tickAgentCursor(now, vp);
  const start = cursorScreenAt(now, vp) ?? agentCursor.rest ?? cursorEntryPoint(vp);
  const hasTarget = cue.mode !== "pulse" && cue.target != null;
  agentCursor.anim = {
    mode: hasTarget ? cue.mode : "pulse",
    label: cue.label,
    target: hasTarget ? { ...cue.target!.point } : null,
    fromX: start.x,
    fromY: start.y,
    start: now,
    flyMs: hasTarget ? CURSOR_FLY_MS : 0,
    holdMs: hasTarget ? CURSOR_HOLD_MS : CURSOR_PULSE_HOLD_MS,
  };
}

/**
 * 每帧调用：动画走完就落定停留位置并清空（下次从这里起飞）。
 * 返回 true 表示这一帧刚好结束——调用方需要再画一帧把残留的最后一帧清掉。
 */
export function tickAgentCursor(now = performance.now(), vp: Viewport): boolean {
  const anim = agentCursor.anim;
  if (!anim) return false;
  const { end } = timingOf(anim);
  if (now < end) return false;
  const final =
    anim.mode !== "pulse" && anim.target
      ? worldToScreen(vp, anim.target.x, anim.target.y)
      : { x: anim.fromX, y: anim.fromY };
  agentCursor.rest = { x: final.x, y: final.y };
  agentCursor.anim = null;
  return true;
}

/** 切标签 / 关闭画布 / 热更新：回到“从未出现”。 */
export function resetAgentCursor(): void {
  agentCursor.anim = null;
  agentCursor.rest = null;
}

/** 这一帧要不要为光标重绘：0 = 不需要，1 = 30fps 够用（停留/淡出），2 = 60fps（飞行与落地手势）。 */
export function agentCursorRate(now = performance.now()): 0 | 1 | 2 {
  const anim = agentCursor.anim;
  if (!anim) return 0;
  const { arrivedAt, end } = timingOf(anim);
  if (now >= end) return 0;
  if (now < arrivedAt) return 2;
  const gestureMs = anim.mode === "write" ? CURSOR_RIPPLE_MS : anim.mode === "read" ? CURSOR_SCAN_MS : CURSOR_PULSE_HOLD_MS;
  return now - arrivedAt < gestureMs ? 2 : 1;
}

export interface AgentCursorFrame {
  mode: AgentCursorMode;
  label: string;
  /** 光标尖端屏幕坐标（CSS px，不含 pulse 的上下浮动） */
  x: number;
  y: number;
  /** 整体不透明度（淡出阶段 < 1） */
  alpha: number;
  phase: "fly" | "hold" | "fade";
  /** 缓动后的飞行进度 0–1；已落地为 1 */
  flight: number;
  /** 落地后经过的毫秒数（飞行中为负） */
  sinceArrived: number;
  /** 飞行路径（仅飞行阶段非空，目标点每帧按当前视口重算） */
  path: { from: { x: number; y: number }; control: { x: number; y: number }; to: { x: number; y: number } } | null;
}

/** 取得当前帧的绘制信息；动画不存在或已结束返回 null（不修改状态，可在任意时刻调用）。 */
export function sampleAgentCursor(now = performance.now(), vp: Viewport): AgentCursorFrame | null {
  const anim = agentCursor.anim;
  if (!anim) return null;
  const { arrivedAt, holdEnd, end } = timingOf(anim);
  if (now >= end) return null;
  const alpha = now < holdEnd ? 1 : Math.max(0, 1 - (now - holdEnd) / CURSOR_FADE_MS);
  if (anim.mode !== "pulse" && anim.target) {
    const anchor = worldToScreen(vp, anim.target.x, anim.target.y);
    if (now < arrivedAt && anim.flyMs > 0) {
      const flight = easeOutCubic(clamp01((now - anim.start) / anim.flyMs));
      const path = flightPath({ x: anim.fromX, y: anim.fromY }, anchor);
      const p = bezierPoint(path.from, path.control, path.to, flight);
      return {
        mode: anim.mode,
        label: anim.label,
        x: p.x,
        y: p.y,
        alpha,
        phase: "fly",
        flight,
        sinceArrived: now - arrivedAt,
        path,
      };
    }
    return {
      mode: anim.mode,
      label: anim.label,
      x: anchor.x,
      y: anchor.y,
      alpha,
      phase: now < holdEnd ? "hold" : "fade",
      flight: 1,
      sinceArrived: now - arrivedAt,
      path: null,
    };
  }
  return {
    mode: "pulse",
    label: anim.label,
    x: anim.fromX,
    y: anim.fromY,
    alpha,
    phase: now < holdEnd ? "hold" : "fade",
    flight: 1,
    sinceArrived: now - arrivedAt,
    path: null,
  };
}

/* ---------- 从一次调用算出光标提示 ---------- */

export function cueForRects(mode: "write" | "read", rects: readonly Rect[], label: string): AgentCursorCue | null {
  const union = unionRects(rects);
  if (!union) return null;
  return {
    mode,
    label,
    target: {
      point: { x: union.x + union.width / 2, y: union.y + union.height / 2 },
      rect: union,
    },
  };
}

function resultTargetIds(value: string | undefined): NodeId[] {
  const ids: NodeId[] = [];
  const result = parseJsonObject(value);
  if (!result) return ids;
  for (const key of ["nodeId", "frameId", "groupId", "setId", "slotId", "componentId"]) {
    const v = result[key];
    if (typeof v === "string" && v) ids.push(v);
  }
  for (const key of ["nodeIds", "created"]) ids.push(...asStringList(result[key]));
  return ids;
}

function argumentTargetIds(tool: string, args: Record<string, unknown>): NodeId[] {
  const ids: NodeId[] = [];
  if (
    tool === "update_node" ||
    tool === "delete_node" ||
    tool === "move_node" ||
    tool === "set_interaction" ||
    tool === "remove_interaction"
  ) {
    ids.push(...asStringList(args.nodeId));
  }
  if (tool === "boolean_op" || tool === "arrange_nodes" || tool === "convert_to_path" || tool === "group_nodes") {
    ids.push(...asStringList(args.nodeIds));
  }
  if (tool === "define_property") ids.push(...asStringList(args.targetNodeId));
  return ids;
}

/**
 * 写工具真正点名的节点 id（最可靠的落点来源）：
 * 先看返回里的新建 / 目标节点（`nodeId` / `frameId` / `groupId` / `setId` / `slotId` /
 * `componentId` / `nodeIds` / `created`），再看参数里显式指定的 `nodeId` / `nodeIds` / `targetNodeId`。
 * 不靠整个改动集合，因此不会因为布局把祖先容器写回而跑偏。
 */
export function explicitTargetIds(tool: string, args: Record<string, unknown>, value: string | undefined): NodeId[] {
  return [...resultTargetIds(value), ...argumentTargetIds(tool, args)];
}

/** 节点 id → 可见画布节点的世界矩形（页面本身不算画布落点，跳过）。 */
function rectsForNodeIds(doc: DocState, ids: Iterable<NodeId>): Rect[] {
  const rects: Rect[] = [];
  for (const id of ids) {
    const node = doc.nodes[id];
    if (!node || node.type === "page") continue;
    const rect = worldRect(doc, id);
    if (rect) rects.push(rect);
  }
  return rects;
}

export interface WriteCursorInput {
  doc: DocState;
  tool: string;
  args: Record<string, unknown>;
  value?: string;
  /** 本次调用期间被 doc 订阅捕获的全部改动 id（含布局写回的祖先） */
  changed: Iterable<NodeId>;
  /** 调用前记录的节点矩形（删除类操作节点已不在文档里时用） */
  preRect?: Rect | null;
  /** 现有描边用的改动矩形（最外层）：显式目标与改动集合都算不出时的最后兜底 */
  fallbackRects: readonly Rect[];
  label: string;
}

/**
 * 写调用的光标落点：显式点名的节点 → 删除前矩形 → 改动集合里最内层的节点 → 现有描边矩形。
 * 全都算不出时退化为原地脉冲。
 */
export function writeCursorCue(input: WriteCursorInput): AgentCursorCue {
  // 返回点名的节点优先（如 boolean_op 的烘焙结果、create_nodes 的新节点）：
  // 它们才是这次调用的产物；参数里的操作数 / 输入只作次选
  let rects = rectsForNodeIds(input.doc, resultTargetIds(input.value));
  if (rects.length === 0) rects = rectsForNodeIds(input.doc, argumentTargetIds(input.tool, input.args));
  if (rects.length === 0 && input.tool === "delete_node" && input.preRect) rects = [input.preRect];
  if (rects.length === 0) rects = markRects(innermostNodes(input.changed, input.doc.nodes), input.doc);
  if (rects.length === 0) rects = [...input.fallbackRects];
  return cueForRects("write", rects, input.label) ?? pulseCue(input.label);
}

export function pulseCue(label: string): AgentCursorCue {
  return { mode: "pulse", label };
}

function rectsFromIds(doc: DocState, ids: Iterable<NodeId>): Rect[] {
  const rects: Rect[] = [];
  for (const id of ids) {
    const rect = worldRect(doc, id);
    if (rect) rects.push(rect);
  }
  return rects;
}

function asStringList(value: unknown): string[] {
  if (typeof value === "string" && value) return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.length > 0);
  }
  return [];
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 只读调用的画布落点：参数里点名了节点 / 子树 / 页面，或结果里给出了命中节点（搜索 / 选区）。
 * 纯数据调用（app_info / get_tokens / list_interactions / search_icons / export_as / screenshot 等）
 * 与无结果、默认整页读取返回原地脉冲。
 */
export function readCursorCue(
  tool: string,
  args: Record<string, unknown>,
  value: string | undefined,
  doc: DocState,
  label: string,
): AgentCursorCue {
  let ids: NodeId[] = [];
  if (tool === "search_nodes") {
    const result = parseJsonObject(value);
    const hits = result && Array.isArray(result.hits) ? result.hits : [];
    ids = hits
      .map((hit) => (hit && typeof hit === "object" ? (hit as { id?: unknown }).id : null))
      .filter((id): id is NodeId => typeof id === "string");
  } else if (tool === "get_selection") {
    const result = parseJsonObject(value);
    ids = result ? asStringList(result.nodeIds) : [];
  } else if (tool === "read_document") {
    if (args.scope === "subtree") ids = asStringList(args.subtreeId);
    else if (args.scope !== "document") ids = asStringList(args.pageId);
  } else if (tool === "inspect_layout") {
    ids = asStringList(args.nodeIds);
    if (ids.length === 0) ids = asStringList(args.pageId);
  } else if (tool === "audit_props") {
    if (args.scope === "subtree") ids = asStringList(args.subtreeId);
    else if (args.scope === "page") ids = asStringList(args.pageId);
  }
  return cueForRects("read", rectsFromIds(doc, ids), label) ?? pulseCue(label);
}

/* ---------- 镜头跟随 ---------- */

/** 目标包围盒是否完整落在视口内（留 VIEW_EDGE_MARGIN_PX 屏幕余量）。 */
export function rectFullyVisible(rect: Rect, vp: Viewport): boolean {
  if (!(vp.zoom > 0) || vp.width <= 0 || vp.height <= 0) return false;
  const margin = VIEW_EDGE_MARGIN_PX / vp.zoom;
  const minX = vp.x + margin;
  const minY = vp.y + margin;
  const maxX = vp.x + vp.width / vp.zoom - margin;
  const maxY = vp.y + vp.height / vp.zoom - margin;
  return rect.x >= minX && rect.y >= minY && rect.x + rect.width <= maxX && rect.y + rect.height <= maxY;
}

export interface CursorCameraPlan {
  /** 要把目标带到视口中心的世界坐标 */
  x: number;
  y: number;
  zoom: number;
}

/**
 * 镜头跟随：目标完整可见就不动（null）；否则平移居中，保持当前缩放不变，
 * 只有目标在当前缩放下比视口还大时才缩小到能装下（不放大）。
 */
export function cameraPlanFor(rect: Rect, vp: Viewport): CursorCameraPlan | null {
  if (rectFullyVisible(rect, vp)) return null;
  const fit = Math.min(
    (vp.width - CAMERA_FIT_PADDING_PX) / Math.max(1, rect.width),
    (vp.height - CAMERA_FIT_PADDING_PX) / Math.max(1, rect.height),
  );
  const zoom = Math.max(0.1, Math.min(vp.zoom, Number.isFinite(fit) && fit > 0 ? fit : vp.zoom));
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, zoom };
}

/* ---------- 绘制（canvas-ui，坐标都是 CSS 像素） ---------- */

const CURSOR_FONT = '700 13px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
/** 箭头相对设计坐标（约 24 单位高）的放大倍数：整体视觉约 40px 高，明显大于系统指针但不压页面 */
const ARROW_SCALE = 1.2;
/** 箭头轮廓（设计坐标，尖端在原点；偏饱满的经典指针造型） */
const ARROW_POINTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 21.2],
  [5.4, 16.1],
  [8.8, 23.8],
  [13, 21.8],
  [9.4, 14.4],
  [15.2, 14.4],
];

/** 圆角把尖端外扩了一圈：把路径整体挪回一点，让视觉尖端仍落在落点坐标上 */
const ARROW_TIP_OFFSET = 3.2;

function drawCursorArrow(g: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
  const s = ARROW_SCALE * scale;
  // 圆角靠“同色粗描边 + 填充”实现：由外到内三层叠出 深色边 → 白边 → 品牌青，所有拐角都是圆的
  const corner = 3.6;
  const white = 1.8;
  const dark = 1;
  const trace = () => {
    g.beginPath();
    g.moveTo(ARROW_POINTS[0][0] * s + ARROW_TIP_OFFSET, ARROW_POINTS[0][1] * s + ARROW_TIP_OFFSET);
    for (let i = 1; i < ARROW_POINTS.length; i += 1) {
      g.lineTo(ARROW_POINTS[i][0] * s + ARROW_TIP_OFFSET, ARROW_POINTS[i][1] * s + ARROW_TIP_OFFSET);
    }
    g.closePath();
  };
  g.save();
  g.translate(x, y);
  g.lineJoin = "round";
  g.lineCap = "round";

  // 最外层：投影 + 深色轮廓
  trace();
  g.shadowColor = "rgba(15, 23, 42, 0.3)";
  g.shadowBlur = 14;
  g.shadowOffsetY = 3;
  g.fillStyle = "rgba(15, 23, 42, 0.85)";
  g.strokeStyle = "rgba(15, 23, 42, 0.85)";
  g.lineWidth = 2 * (corner + white + dark);
  g.fill();
  g.stroke();
  g.shadowColor = "transparent";
  g.shadowBlur = 0;
  g.shadowOffsetY = 0;

  // 白色描边层
  trace();
  g.fillStyle = "rgba(255, 255, 255, 0.98)";
  g.strokeStyle = "rgba(255, 255, 255, 0.98)";
  g.lineWidth = 2 * (corner + white);
  g.fill();
  g.stroke();

  // 品牌青主体（圆角最内层）
  trace();
  g.fillStyle = `rgb(${CURSOR_ACCENT_RGB})`;
  g.strokeStyle = `rgb(${CURSOR_ACCENT_RGB})`;
  g.lineWidth = 2 * corner;
  g.fill();
  g.stroke();
  g.restore();
}

function drawLabelChip(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  vp: Viewport,
): void {
  g.save();
  g.font = CURSOR_FONT;
  const maxTextWidth = 190;
  let label = text.trim() || "agent";
  if (g.measureText(label).width > maxTextWidth) {
    while (label.length > 1 && g.measureText(`${label}…`).width > maxTextWidth) label = label.slice(0, -1);
    label = `${label}…`;
  }
  const width = g.measureText(label).width + 20;
  const height = 28;
  // 名牌挂在箭头尾部下方（略偏右），贴边放不下就翻到另一侧
  let cx = x + 10;
  let cy = y + ARROW_SCALE * 23.8 + 9;
  if (cx + width > vp.width - 8) cx = Math.max(8, x - width - 8);
  if (cy + height > vp.height - 8) cy = Math.max(8, y - height - 8);
  g.beginPath();
  g.roundRect(cx, cy, width, height, 9);
  g.shadowColor = "rgba(15, 23, 42, 0.25)";
  g.shadowBlur = 8;
  g.shadowOffsetY = 2;
  g.fillStyle = `rgb(${CURSOR_ACCENT_RGB})`;
  g.fill();
  g.shadowColor = "transparent";
  g.shadowBlur = 0;
  g.shadowOffsetY = 0;
  g.lineWidth = 2;
  g.strokeStyle = "rgba(255, 255, 255, 0.95)";
  g.stroke();
  g.fillStyle = "rgba(255, 255, 255, 0.99)";
  g.textBaseline = "middle";
  g.fillText(label, cx + 10, cy + height / 2 + 0.5);
  g.restore();
}

function drawRipple(g: CanvasRenderingContext2D, x: number, y: number, sinceArrived: number): void {
  const rings = [
    { delay: 0, maxRadius: 38, alpha: 0.8 },
    { delay: 130, maxRadius: 30, alpha: 0.55 },
  ];
  for (const ring of rings) {
    const t = (sinceArrived - ring.delay) / CURSOR_RIPPLE_MS;
    if (t <= 0 || t >= 1) continue;
    g.beginPath();
    g.arc(x, y, 6 + (ring.maxRadius - 6) * easeOutQuad(t), 0, Math.PI * 2);
    g.strokeStyle = `rgba(${CURSOR_ACCENT_RGB}, ${ring.alpha * (1 - t)})`;
    g.lineWidth = 2.4;
    g.stroke();
  }
}

function drawScanRing(g: CanvasRenderingContext2D, x: number, y: number, sinceArrived: number): void {
  const t = Math.min(1, sinceArrived / CURSOR_SCAN_MS);
  const fade = 1 - Math.max(0, (t - 0.7) / 0.3);
  const radius = 26 + Math.sin(t * Math.PI) * 4;
  g.save();
  g.beginPath();
  g.arc(x, y, radius, 0, Math.PI * 2);
  g.fillStyle = `rgba(${CURSOR_ACCENT_RGB}, ${0.14 * fade})`;
  g.fill();
  g.setLineDash([13, 9]);
  g.lineDashOffset = -sinceArrived * 0.04;
  g.lineWidth = 2.6;
  g.strokeStyle = `rgba(${CURSOR_ACCENT_RGB}, ${0.92 * fade})`;
  g.stroke();
  g.restore();
}

function drawPulseRings(g: CanvasRenderingContext2D, x: number, y: number, sinceArrived: number): void {
  for (let i = 0; i < 2; i += 1) {
    const t = ((sinceArrived + i * 500) % CURSOR_PULSE_HOLD_MS) / CURSOR_PULSE_HOLD_MS;
    g.beginPath();
    g.arc(x, y, 10 + 24 * easeOutQuad(t), 0, Math.PI * 2);
    g.strokeStyle = `rgba(${CURSOR_ACCENT_RGB}, ${0.6 * (1 - t)})`;
    g.lineWidth = 2.2;
    g.stroke();
  }
}

export function drawAgentCursor(g: CanvasRenderingContext2D, vp: Viewport, now = performance.now()): void {
  const frame = sampleAgentCursor(now, vp);
  if (!frame || frame.alpha <= 0) return;
  const { x, y, alpha, mode } = frame;
  const since = frame.sinceArrived;
  g.save();
  // 调用方此时可能已 restore 回单位矩阵：自己设 dpr 变换，坐标一律按 CSS 像素画
  g.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
  g.globalAlpha = alpha;

  // 飞行拖尾：沿同一条路径回采几个更早的位置，越早越淡
  if (frame.phase === "fly" && frame.path) {
    for (let i = 1; i <= 6; i += 1) {
      const t = frame.flight - i * 0.05;
      if (t <= 0) break;
      const p = bezierPoint(frame.path.from, frame.path.control, frame.path.to, t);
      g.beginPath();
      g.arc(p.x, p.y, 4.8 - i * 0.55, 0, Math.PI * 2);
      g.fillStyle = `rgba(${CURSOR_ACCENT_RGB}, ${0.34 * (1 - i / 7)})`;
      g.fill();
    }
  }

  if (frame.phase !== "fly" && since >= 0) {
    if (mode === "write" && since < CURSOR_RIPPLE_MS) drawRipple(g, x, y, since);
    else if (mode === "read" && since < CURSOR_SCAN_MS) drawScanRing(g, x, y, since);
    else if (mode === "pulse") drawPulseRings(g, x, y, since);
  }

  // 写操作落地瞬间轻微按压；脉冲模式轻微上下浮动
  let scale = 1;
  if (mode === "write" && frame.phase !== "fly" && since >= 0 && since < 140) {
    scale = 0.88 + 0.12 * (since / 140);
  }
  const bob = mode === "pulse" ? Math.sin((since / CURSOR_PULSE_HOLD_MS) * Math.PI * 2) * 2 : 0;

  drawLabelChip(g, x, y + bob, frame.label, vp);
  drawCursorArrow(g, x, y + bob, scale);
  g.restore();
}
