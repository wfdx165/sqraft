// 设计体检：audit_props（只读盘点）与 replace_props（批量归一）。
// 规格：docs/specs/design-audit.md。v1 明确不盘点、不改渐变与特效颜色。
import {
  colorDistance,
  CORNER_RADIUS_KEYS,
  getPages,
  isGradientPaint,
  PADDING_SIDE_KEYS,
  resolveNumericLayout,
  resolveNumericStyle,
  resolveTokenValue,
  tokenColorOf,
  tokenNumberOf,
  tokenPathOf,
  type DocNode,
  type DocState,
  type LayoutSpec,
  type NodeId,
  type NodeStyle,
  type TokenType,
} from "../shared";
import type { Handler } from "../types";

/** 可盘点的属性；fill / stroke 是颜色，圆角与内边距逐项统计。 */
const AUDIT_PROPS = [
  "fill",
  "stroke",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "paragraphSpacing",
  "strokeWidth",
  "cornerRadius",
  "gap",
  "padding",
] as const;

type AuditProp = (typeof AUDIT_PROPS)[number];

/** 近配色分组的阈值（OKLab ×100，与严格模式展示 ΔE 的量纲一致）。 */
const NEAR_DELTA = 2;

const MAX_SAMPLES = 20;
/** 每个属性最多回报多少组取值（超出置 truncated）；样本之外还要限组数，避免超大响应。 */
const MAX_GROUPS = 50;

const COLOR_PROPS = new Set<AuditProp>(["fill", "stroke"]);

/** 标量数值属性 ↔ style / layout 上的一对字段。 */
const NUMERIC_SLOTS: Partial<Record<AuditProp, { literal: string; token: string }>> = {
  fontSize: { literal: "fontSize", token: "fontSizeToken" },
  lineHeight: { literal: "lineHeight", token: "lineHeightToken" },
  letterSpacing: { literal: "letterSpacing", token: "letterSpacingToken" },
  paragraphSpacing: { literal: "paragraphSpacing", token: "paragraphSpacingToken" },
  strokeWidth: { literal: "strokeWidth", token: "strokeWidthToken" },
  gap: { literal: "gap", token: "gapToken" },
};

interface Scope {
  kind: "document" | "page" | "subtree";
  roots: NodeId[];
  pages: number;
  components: number;
}

function readScope(doc: DocState, args: Record<string, unknown>, activePageId: NodeId | null): Scope {
  const kind = args.scope === "page" || args.scope === "subtree" ? args.scope : "document";
  if (kind === "page") {
    const pageId = (args.pageId as NodeId | undefined) ?? activePageId ?? getPages(doc)[0]?.id;
    if (!pageId || doc.nodes[pageId]?.type !== "page") throw new Error("pageId 必须是页面 id");
    return { kind, roots: [pageId], pages: 1, components: 0 };
  }
  if (kind === "subtree") {
    const subtreeId = args.subtreeId as NodeId | undefined;
    if (!subtreeId || !doc.nodes[subtreeId]) throw new Error("subtreeId 不存在");
    return { kind, roots: [subtreeId], pages: 0, components: 0 };
  }
  const pages = getPages(doc).map((page) => page.id);
  const components = doc.rootIds.filter((id) => {
    const type = doc.nodes[id]?.type;
    return type === "component" || type === "componentSet";
  });
  return { kind, roots: [...pages, ...components], pages: pages.length, components: components.length };
}

/** 颜色规范成小写 6 位 hex（带 alpha 时 8 位）；认不出就原样返回。 */
function normalizeColor(value: string): string {
  const raw = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(raw)) return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  return raw;
}

/** 纯色 Paint 解析后的 hex（浅色列）；渐变与解析不出来的都返回 null。 */
function resolvedColor(doc: DocState, paint: NonNullable<NodeStyle["fill"]>): string | null {
  if (isGradientPaint(paint)) return null;
  if (!paint.token) return paint.value ?? null;
  const resolved = resolveTokenValue(doc, paint.token, "light", "color");
  return resolved.kind === "value" && typeof resolved.value === "string" ? resolved.value : null;
}

/** 节点解析后的样式与布局：一次算好，数值属性与逐角 / 逐边共用（同 `resolveNumericStyle` 的口径）。 */
interface ResolvedNode {
  style: NodeStyle;
  layout: LayoutSpec | undefined;
}

function resolvedNode(doc: DocState, node: DocNode): ResolvedNode {
  return {
    style: resolveNumericStyle(doc, node.style),
    layout: node.layout ? resolveNumericLayout(doc, node.layout) : undefined,
  };
}

/** 节点上某个属性的当前解析值（颜色给 hex，数值给数字）；没有该属性返回 null。 */
function currentValue(
  doc: DocState,
  node: DocNode,
  prop: AuditProp,
  resolved: ResolvedNode = resolvedNode(doc, node),
): number | string | null {
  const { style, layout } = resolved;
  if (COLOR_PROPS.has(prop)) {
    const paint = style[prop as "fill" | "stroke"];
    if (!paint) return null;
    const hex = resolvedColor(doc, paint);
    return hex === null ? null : normalizeColor(hex);
  }
  const slot = NUMERIC_SLOTS[prop];
  if (!slot) return null;
  const source = prop === "gap" ? layout : style;
  const value = (source as Record<string, unknown> | undefined)?.[slot.literal];
  return typeof value === "number" ? value : null;
}

/** 当前绑定的数值 Token 字段（没有绑定返回 undefined）。 */
function boundToken(node: DocNode, prop: AuditProp): string | undefined {
  const slot = NUMERIC_SLOTS[prop];
  if (!slot) return undefined;
  const source = prop === "gap" ? node.layout : node.style;
  const value = (source as Record<string, unknown> | undefined)?.[slot.token];
  return typeof value === "string" ? value : undefined;
}

interface Group {
  prop: AuditProp;
  value: string | number;
  nodeIds: NodeId[];
  tokens: Set<string>;
}

function collect(
  doc: DocState,
  roots: readonly NodeId[],
  props: readonly AuditProp[],
  includeHidden: boolean,
): { groups: Map<string, Group>; scanned: number } {
  const groups = new Map<string, Group>();
  let scanned = 0;

  const add = (prop: AuditProp, value: string | number, nodeId: NodeId, token?: string): void => {
    // 已绑 Token 与散落字面量即使取值相同也分开：agent 要能一眼看出"这组归过、那组没归"
    const key = `${prop}|${token ?? ""}|${String(value)}`;
    const group = groups.get(key) ?? { prop, value, nodeIds: [], tokens: new Set<string>() };
    group.nodeIds.push(nodeId);
    if (token) group.tokens.add(token);
    groups.set(key, group);
  };

  const visit = (id: NodeId): void => {
    const node = doc.nodes[id];
    if (!node) return;
    // 隐藏节点默认连子树一起跳过（子节点本就不可见）；`includeHidden` 时按普通节点计入，
    // 子节点仍各自按自己的 `visible` 判断
    if (!node.visible && !includeHidden) return;
    scanned += 1;
    const resolved = resolvedNode(doc, node);

    for (const prop of props) {
      if (prop === "cornerRadius" || prop === "padding") continue;
      const value = currentValue(doc, node, prop, resolved);
      if (value === null) continue;
      const token = COLOR_PROPS.has(prop)
        ? (node.style[prop as "fill" | "stroke"] as { token?: string } | undefined)?.token
        : boundToken(node, prop);
      add(prop, value, id, token);
    }

    // 逐角 / 逐边报的是**渲染值**（Token 已解析），与其它数值属性同口径；
    // 绑定关系仍单独记在 tokenRefs 里，agent 才分得清"归过"与"散落"。
    if (props.includes("cornerRadius")) {
      for (const key of CORNER_RADIUS_KEYS) {
        const value = resolved.style.cornerRadius?.[key];
        if (value === undefined) continue;
        add("cornerRadius", value, id, node.style.cornerRadiusTokens?.[key]);
      }
    }
    if (props.includes("padding")) {
      for (const side of PADDING_SIDE_KEYS) {
        const value = resolved.layout?.padding?.[side];
        if (value === undefined) continue;
        add("padding", value, id, node.layout?.paddingTokens?.[side]);
      }
    }

    for (const child of node.children) visit(child);
  };

  for (const root of roots) visit(root);
  return { groups, scanned };
}

/** 颜色近似分组：阈值内合并，`representative` 取出现次数最多的那个值。 */
function nearGroups(items: { value: string | number; count: number }[]) {
  const colors = items
    .filter((item): item is { value: string; count: number } => typeof item.value === "string")
    .filter((item) => tokenColorOf(item.value) !== null);
  const used = new Set<string>();
  const out: { representative: string; total: number; members: string[]; delta: number }[] = [];
  for (const item of colors) {
    if (used.has(item.value)) continue;
    used.add(item.value);
    const members = [item.value];
    let total = item.count;
    let maxDelta = 0;
    for (const other of colors) {
      if (used.has(other.value)) continue;
      const delta = colorDistance(item.value, other.value);
      if (delta === null || delta * 100 > NEAR_DELTA) continue;
      used.add(other.value);
      members.push(other.value);
      total += other.count;
      maxDelta = Math.max(maxDelta, delta * 100);
    }
    if (members.length < 2) continue;
    out.push({ representative: item.value, total, members, delta: Math.round(maxDelta * 10) / 10 });
  }
  return out.sort((a, b) => b.total - a.total);
}

/** `audit_props`：只读盘点散落值（不进 MUTATING_TOOLS）。 */
export const handleAuditProps: Handler = async (ctx, args) => {
  const doc = ctx.store.doc;
  const scope = readScope(doc, args, ctx.getActivePageId?.() ?? null);
  const requested = Array.isArray(args.props) ? (args.props as string[]) : [...AUDIT_PROPS];
  const props = requested.filter((prop): prop is AuditProp => (AUDIT_PROPS as readonly string[]).includes(prop));
  if (props.length === 0) throw new Error(`props 至少要给一个：${AUDIT_PROPS.join(" / ")}`);
  const includeHidden = args.includeHidden === true;
  const groupNear = args.groupNear === true;

  const { groups, scanned } = collect(doc, scope.roots, props, includeHidden);
  const byProp = new Map<AuditProp, Group[]>();
  for (const group of groups.values()) {
    const list = byProp.get(group.prop) ?? [];
    list.push(group);
    byProp.set(group.prop, list);
  }

  let truncated = false;
  const resultProps = props.map((prop) => {
    const list = (byProp.get(prop) ?? []).sort((a, b) => b.nodeIds.length - a.nodeIds.length);
    // 分组数也要有上限：几千个不同色值的稿子否则会返回一个几十万字符的响应
    if (list.length > MAX_GROUPS) truncated = true;
    const items = list.slice(0, MAX_GROUPS).map((group) => {
      // 逐角 / 逐边按"项"计数，但样本节点去重：一个节点绑了四个角不该在样本里出现四次
      const unique = [...new Set(group.nodeIds)];
      if (unique.length > MAX_SAMPLES) truncated = true;
      return {
        value: group.value,
        count: group.nodeIds.length,
        tokenRefs: [...group.tokens].sort(),
        sampleNodeIds: unique.slice(0, MAX_SAMPLES),
      };
    });
    return {
      prop,
      total: list.reduce((sum, group) => sum + group.nodeIds.length, 0),
      groupCount: list.length,
      groups: items,
      ...(groupNear && COLOR_PROPS.has(prop) ? { near: nearGroups(items) } : {}),
    };
  });

  return JSON.stringify({
    ok: true,
    scope: { scope: scope.kind, pages: scope.pages, components: scope.components, nodes: scanned },
    props: resultProps,
    truncated,
  });
};

/* ---------------- replace_props ---------------- */

type Target = { token: string };
type Side = string | number | Target;

interface Replacement {
  prop: AuditProp;
  from: Side;
  to: Side;
}

function readSide(prop: AuditProp, raw: unknown, role: "from" | "to"): Side {
  if (raw && typeof raw === "object" && "token" in raw) {
    const path = tokenPathOf((raw as { token: unknown }).token);
    if (!path) throw new Error(`${role}.token 不合法`);
    return { token: path };
  }
  if (COLOR_PROPS.has(prop)) {
    const color = tokenColorOf(raw);
    if (!color) throw new Error(`${role} 必须是颜色字面量或 { token }`);
    return normalizeColor(color);
  }
  const number = tokenNumberOf(raw);
  if (number === null) throw new Error(`${role} 必须是数值或 { token }`);
  return number;
}

function readReplacement(raw: unknown, strict: boolean): Replacement {
  if (!raw || typeof raw !== "object") throw new Error("replacements 的每一项必须是对象");
  const entry = raw as Record<string, unknown>;
  const prop = entry.prop as AuditProp;
  if (!(AUDIT_PROPS as readonly string[]).includes(prop)) {
    throw new Error(`replacements.prop 只能是 ${AUDIT_PROPS.join(" / ")}`);
  }
  const from = readSide(prop, entry.from, "from");
  const to = readSide(prop, entry.to, "to");
  if (strict && typeof to !== "object") {
    throw new Error("TOKEN_REQUIRED: strict mode only accepts token targets; call define_token first.");
  }
  return { prop, from, to };
}

function assertTargetToken(doc: DocState, prop: AuditProp, target: Target): void {
  const entry = doc.tokens[target.token];
  const expected: TokenType = COLOR_PROPS.has(prop) ? "color" : "number";
  if (!entry) throw new Error(`Token "${target.token}" 不存在：先用 define_token 建好再归一`);
  if (entry.type !== expected) {
    throw new Error(`Token "${target.token}" 是 ${entry.type} Token，不能用在 ${prop} 上`);
  }
}

interface Skip {
  reason: string;
  prop: AuditProp;
  count: number;
  sampleNodeIds: NodeId[];
}

/** `replace_props`：批量改写，一次调用一个撤销步（执行器负责包事务）。 */
export const handleReplaceProps: Handler = async (ctx, args) => {
  const doc = ctx.store.doc;
  const scope = readScope(doc, args, ctx.getActivePageId?.() ?? null);
  const rawList = Array.isArray(args.replacements) ? args.replacements : [];
  if (rawList.length === 0) throw new Error("replacements 不能为空");
  const strict = doc.strictTokens === true;
  const replacements = rawList.map((raw) => readReplacement(raw, strict));
  for (const replacement of replacements) {
    if (typeof replacement.to === "object") assertTargetToken(doc, replacement.prop, replacement.to);
  }

  const byProp = new Map<AuditProp, number>();
  const skipped = new Map<string, Skip>();
  /** 被改动的节点（去重）：`changed` 报节点数，`byProp` 报命中次数。 */
  const touched = new Set<NodeId>();

  const skip = (reason: string, prop: AuditProp, nodeId: NodeId): void => {
    const key = `${reason}|${prop}`;
    const entry = skipped.get(key) ?? { reason, prop, count: 0, sampleNodeIds: [] };
    entry.count += 1;
    if (entry.sampleNodeIds.length < MAX_SAMPLES) entry.sampleNodeIds.push(nodeId);
    skipped.set(key, entry);
  };
  const bump = (prop: AuditProp, nodeId: NodeId): void => {
    byProp.set(prop, (byProp.get(prop) ?? 0) + 1);
    touched.add(nodeId);
  };

  const visit = (id: NodeId): void => {
    const node = doc.nodes[id];
    if (!node || !node.visible) return;
    let style = node.style;
    let layout = node.layout;
    let styleDirty = false;
    let layoutDirty = false;
    // 与盘点同一口径：数值比较用解析后的值（Token 绑定不按字面量改写）
    const resolved = resolvedNode(doc, node);

    for (const { prop, from, to } of replacements) {
      if (COLOR_PROPS.has(prop)) {
        const key = prop as "fill" | "stroke";
        const paint = style[key];
        if (!paint) continue;
        if (isGradientPaint(paint)) {
          skip("gradient", prop, id);
          continue;
        }
        if (typeof from === "object") {
          if (paint.token !== from.token) continue;
        } else {
          if (paint.token) {
            skip("token-bound", prop, id);
            continue;
          }
          if (normalizeColor(paint.value ?? "") !== from) continue;
        }
        style = { ...style, [key]: typeof to === "object" ? { token: to.token } : { value: to } };
        styleDirty = true;
        bump(prop, id);
        continue;
      }

      if (prop === "cornerRadius" || prop === "padding") {
        const result = replaceSides(style, layout, prop, from, to);
        if (result !== null) {
          style = result.style;
          if (result.layout) layout = result.layout;
          styleDirty = true;
          if (result.layout) layoutDirty = true;
          bump(prop, id);
        }
        continue;
      }

      const value = currentValue(doc, node, prop, resolved);
      if (value === null) continue;
      const bound = boundToken(node, prop);
      if (typeof from === "object") {
        if (bound !== from.token) continue;
      } else {
        // 与颜色 / 逐角同一口径（规格表：已绑 Token 且 from 不是那条 Token → 跳过）：
        // 绑着 Token 就不按字面量改写，否则等于悄悄把设计系统脱钩
        if (bound) {
          skip("token-bound", prop, id);
          continue;
        }
        if (value !== from) continue;
      }
      if (typeof to === "object") {
        const slot = NUMERIC_SLOTS[prop];
        if (!slot) continue;
        const target = prop === "gap" ? layout : style;
        if (!target) continue;
        const next = { ...(target as Record<string, unknown>), [slot.token]: to.token };
        if (prop === "gap") layout = next as unknown as LayoutSpec;
        else style = next as unknown as NodeStyle;
        layoutDirty = layoutDirty || prop === "gap";
        styleDirty = styleDirty || prop !== "gap";
      } else {
        const slot = NUMERIC_SLOTS[prop];
        if (!slot) continue;
        // 只传字面量 = 解绑对应 Token（与检查器的既有约定一致）
        if (prop === "gap" && layout) {
          layout = { ...layout, gap: to as number, gapToken: undefined };
          layoutDirty = true;
        } else {
          style = { ...style, [slot.literal]: to, [slot.token]: undefined } as NodeStyle;
          styleDirty = true;
        }
      }
      bump(prop, id);
    }

    if (styleDirty || (layoutDirty && layout)) {
      ctx.store.apply(
        {
          type: "node.update",
          params: {
            nodeId: id,
            patch: { ...(styleDirty ? { style } : {}), ...(layoutDirty && layout ? { layout } : {}) },
          },
        },
        "ai:replace_props",
      );
    }
    for (const child of node.children) visit(child);
  };

  for (const root of scope.roots) visit(root);

  return JSON.stringify({
    ok: true,
    changed: touched.size,
    byProp: Object.fromEntries(byProp),
    skipped: [...skipped.values()],
  });
};

/**
 * 逐角 / 逐边替换：只改未绑定 Token 的那几项，返回是否命中。
 * 命中时返回新的 style / layout（整体替换，遵守不变式 5）。
 */
function replaceSides(
  style: NodeStyle,
  layout: LayoutSpec | undefined,
  prop: "cornerRadius" | "padding",
  from: Side,
  to: Side,
): { style: NodeStyle; layout?: LayoutSpec } | null {
  if (typeof from === "object" && typeof to === "object") {
    const tokenKey = prop === "cornerRadius" ? "cornerRadiusTokens" : "paddingTokens";
    const source = prop === "cornerRadius" ? style : layout;
    if (!source) return null;
    const tokens = (source as Record<string, unknown>)[tokenKey] as Record<string, string> | undefined;
    if (!tokens) return null;
    const keys = prop === "cornerRadius" ? CORNER_RADIUS_KEYS : PADDING_SIDE_KEYS;
    let hit = false;
    const nextTokens = { ...tokens };
    for (const key of keys) {
      if (nextTokens[key] !== from.token) continue;
      nextTokens[key] = to.token;
      hit = true;
    }
    if (!hit) return null;
    if (prop === "cornerRadius") return { style: { ...style, cornerRadiusTokens: nextTokens } };
    return { style, layout: { ...(layout as LayoutSpec), paddingTokens: nextTokens } };
  }
  if (typeof from !== "number" || typeof to !== "number") return null;
  const keys = prop === "cornerRadius" ? CORNER_RADIUS_KEYS : PADDING_SIDE_KEYS;
  const literalOf = prop === "cornerRadius" ? style.cornerRadius : layout?.padding;
  const tokenKey = prop === "cornerRadius" ? "cornerRadiusTokens" : "paddingTokens";
  const source = prop === "cornerRadius" ? style : layout;
  if (!literalOf || !source) return null;
  const tokens = ((source as Record<string, unknown>)[tokenKey] ?? {}) as Record<string, string>;
  let hit = false;
  const nextLiteral = { ...literalOf } as Record<string, number>;
  for (const key of keys) {
    if (tokens[key]) continue; // 已绑定的角 / 边不动
    if (nextLiteral[key] !== from) continue;
    nextLiteral[key] = to;
    hit = true;
  }
  if (!hit) return null;
  if (prop === "cornerRadius") {
    return { style: { ...style, cornerRadius: nextLiteral as unknown as NodeStyle["cornerRadius"] } };
  }
  return { style, layout: { ...(layout as LayoutSpec), padding: nextLiteral as unknown as LayoutSpec["padding"] } };
}
