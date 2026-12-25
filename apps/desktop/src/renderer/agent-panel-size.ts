/**
 * 右下角 Agent 浮动卡片的尺寸与位置记忆（`sqraft.agent-panel.v1`）。
 * 显隐状态不落盘；只记宽高与自定义位置（x/y 为 null 表示仍用默认左下角锚点）。
 */
import { reactive } from "vue";

export const AGENT_PANEL_STORAGE_KEY = "sqraft.agent-panel.v1";
export const AGENT_PANEL_MIN_WIDTH = 300;
export const AGENT_PANEL_MAX_WIDTH = 520;
export const AGENT_PANEL_DEFAULT_WIDTH = 360;
export const AGENT_PANEL_MIN_HEIGHT = 320;
export const AGENT_PANEL_DEFAULT_MIN_HEIGHT = 380;
export const AGENT_PANEL_DEFAULT_MAX_HEIGHT = 560;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function workspaceHeightPx(): number {
  if (typeof window === "undefined") return 800;
  return Math.max(400, window.innerHeight - 34);
}

function defaultHeight(): number {
  const raw = Math.round(workspaceHeightPx() * 0.6);
  return Math.min(AGENT_PANEL_DEFAULT_MAX_HEIGHT, Math.max(AGENT_PANEL_DEFAULT_MIN_HEIGHT, raw));
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampWidth(value: number): number {
  return Math.round(Math.min(AGENT_PANEL_MAX_WIDTH, Math.max(AGENT_PANEL_MIN_WIDTH, value)));
}

function clampHeight(value: number): number {
  return Math.round(Math.max(AGENT_PANEL_MIN_HEIGHT, value));
}

function loadSize(): { width: number; height: number; x: number | null; y: number | null } {
  try {
    const raw = storage()?.getItem(AGENT_PANEL_STORAGE_KEY);
    if (!raw) return { width: AGENT_PANEL_DEFAULT_WIDTH, height: defaultHeight(), x: null, y: null };
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown; x?: unknown; y?: unknown };
    const width = finiteNumber(parsed.width);
    const height = finiteNumber(parsed.height);
    const x = finiteNumber(parsed.x);
    const y = finiteNumber(parsed.y);
    return {
      width: clampWidth(width ?? AGENT_PANEL_DEFAULT_WIDTH),
      height: clampHeight(height ?? defaultHeight()),
      x,
      y,
    };
  } catch {
    return { width: AGENT_PANEL_DEFAULT_WIDTH, height: defaultHeight(), x: null, y: null };
  }
}

export const agentPanelSize = reactive(loadSize());

export const agentPanelPosition = reactive({
  x: agentPanelSize.x,
  y: agentPanelSize.y,
});

export function setAgentPanelSize(width: number, height: number): void {
  agentPanelSize.width = clampWidth(width);
  agentPanelSize.height = clampHeight(height);
}

export function setAgentPanelPosition(x: number, y: number): void {
  agentPanelPosition.x = Math.round(x);
  agentPanelPosition.y = Math.round(y);
}

export function clearAgentPanelPosition(): void {
  agentPanelPosition.x = null;
  agentPanelPosition.y = null;
}

export function persistAgentPanelSize(): void {
  try {
    storage()?.setItem(
      AGENT_PANEL_STORAGE_KEY,
      JSON.stringify({
        width: agentPanelSize.width,
        height: agentPanelSize.height,
        x: agentPanelPosition.x,
        y: agentPanelPosition.y,
      }),
    );
  } catch {
    /* 隐私模式下写不进去只影响下次启动 */
  }
}

export function maxAgentPanelWidth(viewportWidth: number, rightInset: number): number {
  return Math.max(AGENT_PANEL_MIN_WIDTH, Math.min(AGENT_PANEL_MAX_WIDTH, viewportWidth - rightInset - 14));
}

export function maxAgentPanelHeight(viewportHeight: number): number {
  const workspaceHeight = Math.max(400, viewportHeight - 34);
  return Math.max(AGENT_PANEL_MIN_HEIGHT, Math.round(workspaceHeight * 0.85));
}
