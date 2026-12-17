import { beforeEach, describe, expect, it } from "vitest";
import { createDocWithPage, createNode, firstPageId, worldRect, type DocNode, type DocState } from "@sqraft/core";
import { worldToScreen, type Viewport } from "@sqraft/render";
import {
  CURSOR_FADE_MS,
  CURSOR_FLY_MS,
  CURSOR_HOLD_MS,
  CURSOR_PULSE_HOLD_MS,
  CURSOR_RIPPLE_MS,
  agentCursor,
  agentCursorRate,
  beginAgentCursor,
  cameraPlanFor,
  cueForRects,
  cursorEntryPoint,
  cursorScreenAt,
  drawAgentCursor,
  explicitTargetIds,
  pulseCue,
  readCursorCue,
  rectFullyVisible,
  resetAgentCursor,
  sampleAgentCursor,
  tickAgentCursor,
  writeCursorCue,
} from "./agent-cursor";

function doc(): { state: DocState; pageId: string } {
  const state = createDocWithPage();
  return { state, pageId: firstPageId(state)! };
}

function add(
  state: DocState,
  parentId: string,
  patch: Parameters<typeof createNode>[1] = {},
): DocNode {
  const node = createNode("rect", { parentId, ...patch });
  state.nodes[node.id] = node;
  state.nodes[parentId].children.push(node.id);
  return node;
}

const VP: Viewport = { x: 0, y: 0, zoom: 1, width: 800, height: 600, dpr: 1 };

beforeEach(() => {
  resetAgentCursor();
});

describe("光标落点", () => {
  it("没有改动矩形时不出写光标（交给原地脉冲）", () => {
    expect(cueForRects("write", [], "claude-code/2.1")).toBeNull();
  });

  it("多个改动矩形取并集中心", () => {
    const cue = cueForRects(
      "write",
      [
        { x: 100, y: 100, width: 40, height: 20 },
        { x: 160, y: 120, width: 60, height: 40 },
      ],
      "claude-code/2.1",
    );
    expect(cue).toEqual({
      mode: "write",
      label: "claude-code/2.1",
      target: { point: { x: 160, y: 130 }, rect: { x: 100, y: 100, width: 120, height: 60 } },
    });
  });
});

describe("只读调用的落点", () => {
  it("search_nodes 有结果飞向命中节点并集中心", () => {
    const { state, pageId } = doc();
    const a = add(state, pageId, { x: 10, y: 20, width: 100, height: 100 });
    const b = add(state, pageId, { x: 110, y: 20, width: 100, height: 100 });
    const value = JSON.stringify({
      hits: [
        { id: b.id, name: "b" },
        { id: a.id, name: "a" },
      ],
      hasMore: false,
    });

    const cue = readCursorCue("search_nodes", { name: "x" }, value, state, "codex");
    expect(cue.mode).toBe("read");
    expect(cue.target?.point).toEqual({ x: 110, y: 70 });
    expect(cue.target?.rect).toEqual({ x: 10, y: 20, width: 200, height: 100 });
  });

  it("search_nodes 没有结果原地脉冲", () => {
    const { state } = doc();
    const cue = readCursorCue("search_nodes", { name: "x" }, JSON.stringify({ hits: [], hasMore: false }), state, "codex");
    expect(cue).toEqual(pulseCue("codex"));
  });

  it("get_selection 飞向选中节点", () => {
    const { state, pageId } = doc();
    const a = add(state, pageId, { x: 300, y: 40, width: 80, height: 60 });
    const cue = readCursorCue("get_selection", {}, JSON.stringify({ nodeIds: [a.id] }), state, "codex");
    expect(cue.mode).toBe("read");
    expect(cue.target?.point).toEqual({ x: 340, y: 70 });
  });

  it("get_selection 空选区原地脉冲", () => {
    const { state } = doc();
    expect(readCursorCue("get_selection", {}, JSON.stringify({ nodeIds: [] }), state, "codex").mode).toBe("pulse");
  });

  it("read_document：subtreeId 指向子树根，pageId 指向页面，其余原地脉冲", () => {
    const { state, pageId } = doc();
    const frame = add(state, pageId, { x: 50, y: 60, width: 200, height: 100 });

    expect(readCursorCue("read_document", { scope: "subtree", subtreeId: frame.id }, undefined, state, "x").target?.point).toEqual({
      x: 150,
      y: 110,
    });
    expect(readCursorCue("read_document", { scope: "page", pageId }, undefined, state, "x").target?.point).toEqual({
      x: state.nodes[pageId].width / 2,
      y: state.nodes[pageId].height / 2,
    });
    expect(readCursorCue("read_document", { scope: "document" }, undefined, state, "x").mode).toBe("pulse");
    expect(readCursorCue("read_document", {}, undefined, state, "x").mode).toBe("pulse");
  });

  it("inspect_layout 与 audit_props 按参数里的节点 / 页面落点", () => {
    const { state, pageId } = doc();
    const frame = add(state, pageId, { x: 10, y: 10, width: 100, height: 100 });

    expect(readCursorCue("inspect_layout", { nodeIds: [frame.id] }, undefined, state, "x").target?.point).toEqual({ x: 60, y: 60 });
    expect(readCursorCue("inspect_layout", {}, undefined, state, "x").mode).toBe("pulse");
    expect(readCursorCue("audit_props", { scope: "subtree", subtreeId: frame.id }, undefined, state, "x").target?.point).toEqual({
      x: 60,
      y: 60,
    });
    expect(readCursorCue("audit_props", { scope: "page", pageId }, undefined, state, "x").mode).toBe("read");
    expect(readCursorCue("audit_props", { scope: "document" }, undefined, state, "x").mode).toBe("pulse");
  });

  it("纯数据调用一律原地脉冲", () => {
    const { state, pageId } = doc();
    const frame = add(state, pageId, { x: 10, y: 10, width: 100, height: 100 });
    for (const tool of ["app_info", "app_state", "get_tokens", "list_interactions", "search_icons", "screenshot", "export_as"]) {
      const cue = readCursorCue(tool, { nodeIds: [frame.id], pageId }, "{}", state, "x");
      expect(cue.mode, tool).toBe("pulse");
    }
  });
});

describe("写调用落点（不受布局写回的祖先容器影响）", () => {
  it("update_node 改布局容器里的子节点：落在子节点本身而不是整屏中心", () => {
    const { state, pageId } = doc();
    const screen = add(state, pageId, { name: "屏幕", x: 20, y: 28, width: 430, height: 900 });
    const body = add(state, screen.id, { name: "内容区", x: 0, y: 288, width: 430, height: 470 });
    const button = add(state, body.id, { name: "主按钮", x: 24, y: 380, width: 382, height: 52 });

    // 布局求解把祖先容器也写回了：改动集合里同时有屏幕 / 内容区 / 按钮
    const cue = writeCursorCue({
      doc: state,
      tool: "update_node",
      args: { nodeId: button.id, fill: "#111827" },
      value: JSON.stringify({ ok: true }),
      changed: [screen.id, body.id, button.id],
      preRect: null,
      fallbackRects: [{ x: 20, y: 28, width: 430, height: 900 }],
      label: "codex",
    });

    expect(cue.mode).toBe("write");
    // 屏幕中心是 (235, 478)；按钮世界坐标 (20+24, 28+288+380) = (44, 696)，中心 (235, 722)
    expect(cue.target?.point).toEqual({ x: 20 + 24 + 382 / 2, y: 28 + 288 + 380 + 52 / 2 });
    expect(cue.target?.rect).toEqual({ x: 20 + 24, y: 28 + 288 + 380, width: 382, height: 52 });
  });

  it("返回里点名的节点优先于改动集合里的父容器（create_node / create_nodes）", () => {
    const { state, pageId } = doc();
    const card = add(state, pageId, { name: "卡片", x: 100, y: 100, width: 300, height: 200 });
    const created = add(state, card.id, { name: "新标题", x: 20, y: 20, width: 120, height: 30 });

    const cue = writeCursorCue({
      doc: state,
      tool: "create_node",
      args: { kind: "text", parentId: card.id },
      value: JSON.stringify({ ok: true, nodeId: created.id }),
      changed: [card.id, created.id],
      preRect: null,
      fallbackRects: [],
      label: "a",
    });
    expect(cue.target?.point).toEqual({ x: 120 + 60, y: 120 + 15 });
  });

  it("boolean_op 落在烘焙结果而不是操作数并集", () => {
    const { state, pageId } = doc();
    const a = add(state, pageId, { x: 0, y: 0, width: 100, height: 100 });
    const b = add(state, pageId, { x: 200, y: 0, width: 100, height: 100 });
    const out = add(state, pageId, { x: 50, y: 0, width: 200, height: 100 });

    const cue = writeCursorCue({
      doc: state,
      tool: "boolean_op",
      args: { op: "union", nodeIds: [a.id, b.id] },
      value: JSON.stringify({ ok: true, nodeId: out.id }),
      changed: [out.id],
      preRect: null,
      fallbackRects: [],
      label: "a",
    });
    expect(cue.target?.rect).toEqual({ x: 50, y: 0, width: 200, height: 100 });
    expect(explicitTargetIds("boolean_op", { nodeIds: [a.id, b.id] }, JSON.stringify({ ok: true, nodeId: out.id }))).toEqual([
      out.id,
      a.id,
      b.id,
    ]);
  });

  it("delete_node 用调用前记录的原矩形（节点已不在文档里）", () => {
    const { state, pageId } = doc();
    const frame = add(state, pageId, { x: 40, y: 40, width: 400, height: 300 });
    const child = add(state, frame.id, { x: 10, y: 20, width: 120, height: 60 });
    const preRect = worldRect(state, child.id);
    delete state.nodes[child.id];
    frame.children = frame.children.filter((id) => id !== child.id);

    const cue = writeCursorCue({
      doc: state,
      tool: "delete_node",
      args: { nodeId: child.id },
      value: JSON.stringify({ ok: true }),
      changed: [child.id, frame.id],
      preRect,
      fallbackRects: [{ x: 40, y: 40, width: 400, height: 300 }],
      label: "a",
    });
    expect(cue.target?.rect).toEqual({ x: 50, y: 60, width: 120, height: 60 });
  });

  it("没有显式节点时回退到改动集合里最内层的节点（不再取整屏）", () => {
    const { state, pageId } = doc();
    const screen = add(state, pageId, { x: 20, y: 28, width: 430, height: 900 });
    const a = add(state, screen.id, { x: 40, y: 700, width: 100, height: 40 });
    const b = add(state, screen.id, { x: 240, y: 700, width: 100, height: 40 });

    const cue = writeCursorCue({
      doc: state,
      tool: "replace_props",
      args: {},
      value: JSON.stringify({ ok: true }),
      changed: [pageId, screen.id, a.id, b.id],
      preRect: null,
      fallbackRects: [{ x: 20, y: 28, width: 430, height: 900 }],
      label: "a",
    });
    expect(cue.target?.rect).toEqual({ x: 20 + 40, y: 28 + 700, width: 300, height: 40 });
  });

  it("显式节点与改动集合都算不出时用现有描边矩形兜底，再不行原地脉冲", () => {
    const { state, pageId } = doc();
    const fallback = { x: 10, y: 10, width: 50, height: 50 };
    const cue = writeCursorCue({
      doc: state,
      tool: "define_token",
      args: {},
      value: JSON.stringify({ ok: true, path: "color/x" }),
      changed: [],
      preRect: null,
      fallbackRects: [fallback],
      label: "a",
    });
    expect(cue.target?.rect).toEqual(fallback);

    // 只改页面节点（如页面改名）：页面不是画布落点 → 原地脉冲
    const pulse = writeCursorCue({
      doc: state,
      tool: "update_node",
      args: { nodeId: pageId, name: "新页名" },
      value: JSON.stringify({ ok: true }),
      changed: [pageId],
      preRect: null,
      fallbackRects: [],
      label: "a",
    });
    expect(pulse).toEqual(pulseCue("a"));
  });
});

describe("镜头跟随", () => {
  it("目标完整可见（留边距）时不动镜头", () => {
    expect(rectFullyVisible({ x: 100, y: 100, width: 200, height: 100 }, VP)).toBe(true);
    expect(cameraPlanFor({ x: 100, y: 100, width: 200, height: 100 }, VP)).toBeNull();
  });

  it("贴边的目标不算完整可见", () => {
    expect(rectFullyVisible({ x: 0, y: 100, width: 100, height: 100 }, VP)).toBe(false);
  });

  it("目标部分或完全在视口外：平移到居中并保持当前缩放", () => {
    const plan = cameraPlanFor({ x: 900, y: 100, width: 100, height: 60 }, VP);
    expect(plan).toEqual({ x: 950, y: 130, zoom: 1 });
    const zoomed: Viewport = { ...VP, zoom: 0.5, x: 100, y: 100 };
    const plan2 = cameraPlanFor({ x: 5000, y: 100, width: 100, height: 60 }, zoomed);
    expect(plan2?.zoom).toBe(0.5);
    expect(plan2?.x).toBe(5050);
  });

  it("目标在当前缩放下比视口还大时才缩小，不放大", () => {
    const plan = cameraPlanFor({ x: 0, y: 0, width: 2000, height: 400 }, VP);
    expect(plan?.zoom).toBeLessThan(1);
    // (800 - 160) / 2000 = 0.32；(600 - 160) / 400 = 1.1 → 取更小者
    expect(plan?.zoom).toBeCloseTo(0.32, 5);

    const small = cameraPlanFor({ x: 20, y: 20, width: 10, height: 10 }, { ...VP, zoom: 0.2 });
    expect(small?.zoom).toBeLessThanOrEqual(0.2);
  });
});

describe("动画时间线", () => {
  it("写调用：从右下角入场飞到目标，停一会儿淡出，结束后记住停留位置", () => {
    const cue = cueForRects("write", [{ x: 100, y: 50, width: 100, height: 100 }], "claude-code/2.1")!;
    beginAgentCursor(cue, VP, 0);
    const entry = cursorEntryPoint(VP);
    expect(entry).toEqual({ x: 752, y: 552 });

    const first = sampleAgentCursor(0, VP)!;
    expect(first.phase).toBe("fly");
    expect(first.x).toBeCloseTo(entry.x, 5);
    expect(first.y).toBeCloseTo(entry.y, 5);
    expect(first.label).toBe("claude-code/2.1");
    expect(agentCursorRate(0)).toBe(2);

    const mid = sampleAgentCursor(CURSOR_FLY_MS / 2, VP)!;
    expect(mid.phase).toBe("fly");
    expect(mid.x).toBeLessThan(entry.x);
    expect(mid.x).toBeGreaterThan(150);

    const arrivedAt = CURSOR_FLY_MS;
    const landed = sampleAgentCursor(arrivedAt + 1, VP)!;
    const target = worldToScreen(VP, 150, 100);
    expect(landed.phase).toBe("hold");
    expect(landed.x).toBeCloseTo(target.x, 5);
    expect(landed.y).toBeCloseTo(target.y, 5);
    // 落地前 520ms 是 60fps 手势，之后 30fps 停留
    expect(agentCursorRate(arrivedAt + CURSOR_RIPPLE_MS - 1)).toBe(2);
    expect(agentCursorRate(arrivedAt + CURSOR_RIPPLE_MS + 1)).toBe(1);

    const fadeAt = arrivedAt + CURSOR_HOLD_MS;
    expect(sampleAgentCursor(fadeAt + CURSOR_FADE_MS / 2, VP)!.alpha).toBeCloseTo(0.5, 1);
    expect(agentCursorRate(fadeAt + CURSOR_FADE_MS)).toBe(0);
    expect(sampleAgentCursor(fadeAt + CURSOR_FADE_MS, VP)).toBeNull();

    tickAgentCursor(fadeAt + CURSOR_FADE_MS, VP);
    expect(agentCursor.anim).toBeNull();
    expect(agentCursor.rest).toEqual({ x: target.x, y: target.y });
  });

  it("下一次调用从上次淡出的位置起飞，而不是再回右下角", () => {
    beginAgentCursor(cueForRects("read", [{ x: 100, y: 50, width: 100, height: 100 }], "a")!, VP, 0);
    tickAgentCursor(CURSOR_FLY_MS + CURSOR_HOLD_MS + CURSOR_FADE_MS + 10, VP);
    const rest = agentCursor.rest!;

    beginAgentCursor(cueForRects("read", [{ x: 400, y: 250, width: 100, height: 100 }], "b")!, VP, 10_000);
    const start = sampleAgentCursor(10_000, VP)!;
    expect(start.x).toBeCloseTo(rest.x, 5);
    expect(start.y).toBeCloseTo(rest.y, 5);
  });

  it("连续调用：正在播的时候新调用从当前位置继续飞", () => {
    beginAgentCursor(cueForRects("write", [{ x: 100, y: 50, width: 100, height: 100 }], "a")!, VP, 0);
    const now = CURSOR_FLY_MS / 2;
    const mid = cursorScreenAt(now, VP)!;
    beginAgentCursor(cueForRects("write", [{ x: 500, y: 300, width: 100, height: 100 }], "b")!, VP, now);
    const restarted = sampleAgentCursor(now, VP)!;
    expect(restarted.label).toBe("b");
    expect(restarted.x).toBeCloseTo(mid.x, 5);
    expect(restarted.y).toBeCloseTo(mid.y, 5);
  });

  it("无落点调用原地脉冲：不飞、到时淡出", () => {
    beginAgentCursor(pulseCue("codex"), VP, 0);
    const start = sampleAgentCursor(0, VP)!;
    const entry = cursorEntryPoint(VP);
    expect(start.mode).toBe("pulse");
    expect(start.x).toBe(entry.x);
    expect(start.y).toBe(entry.y);
    expect(start.phase).toBe("hold");
    expect(sampleAgentCursor(CURSOR_PULSE_HOLD_MS - 1, VP)!.phase).toBe("hold");
    expect(agentCursorRate(CURSOR_PULSE_HOLD_MS - 1)).toBe(2);
    expect(agentCursorRate(CURSOR_PULSE_HOLD_MS + 1)).toBe(1);
    tickAgentCursor(CURSOR_PULSE_HOLD_MS + CURSOR_FADE_MS, VP);
    expect(agentCursor.rest).toEqual(entry);
  });

  it("停留期间镜头移动，光标尖端跟着目标走", () => {
    beginAgentCursor(cueForRects("write", [{ x: 100, y: 50, width: 100, height: 100 }], "a")!, VP, 0);
    const arrivedAt = CURSOR_FLY_MS + 10;
    const before = sampleAgentCursor(arrivedAt, VP)!;
    const moved: Viewport = { ...VP, x: 80, y: 40 };
    const after = sampleAgentCursor(arrivedAt, moved)!;
    expect(after.x).toBeCloseTo(before.x - 80, 5);
    expect(after.y).toBeCloseTo(before.y - 40, 5);
  });

  it("结束时 tick 返回 true 且只返回一次（调用方据此补画一帧清屏）", () => {
    beginAgentCursor(cueForRects("write", [{ x: 100, y: 50, width: 100, height: 100 }], "a")!, VP, 0);
    const end = CURSOR_FLY_MS + CURSOR_HOLD_MS + CURSOR_FADE_MS;
    expect(tickAgentCursor(end - 1, VP)).toBe(false);
    expect(agentCursor.anim).not.toBeNull();
    expect(tickAgentCursor(end, VP)).toBe(true);
    expect(agentCursor.anim).toBeNull();
    expect(agentCursor.rest).not.toBeNull();
    expect(tickAgentCursor(end + 1, VP)).toBe(false);
  });

  it("reset 清空动画与停留位置", () => {
    beginAgentCursor(pulseCue("codex"), VP, 0);
    resetAgentCursor();
    expect(agentCursor.anim).toBeNull();
    expect(agentCursor.rest).toBeNull();
    expect(sampleAgentCursor(0, VP)).toBeNull();
  });

  it("drawAgentCursor 在动画期间绘制且不抛错", () => {
    const calls: string[] = [];
    const g = new Proxy({} as Record<string | symbol, unknown>, {
      get(_target, prop) {
        if (typeof prop === "string") calls.push(prop);
        if (prop === "measureText") return () => ({ width: 60 });
        return () => {};
      },
      set() {
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    beginAgentCursor(cueForRects("write", [{ x: 100, y: 50, width: 100, height: 100 }], "claude-code/2.1")!, VP, 0);
    expect(() => drawAgentCursor(g, VP, CURSOR_FLY_MS / 2)).not.toThrow();
    expect(() => drawAgentCursor(g, VP, CURSOR_FLY_MS + 100)).not.toThrow();
    expect(() => drawAgentCursor(g, VP, 100_000)).not.toThrow();
    expect(calls).toContain("setTransform");
    expect(calls).toContain("fill");
    expect(calls).toContain("fillText");
  });
});
