/**
 * Agent 光标开关：用户偏好存 `preferences.json` 的 `mcp.agentCursor`（缺省开启），
 * 系统开启“减弱动效”时自动降级为静态高亮（不飞、不涟漪，只保留现有描边与胶囊）。
 */
import { reactive } from "vue";

export const agentCursorPref = reactive({
  /** 主进程读回的偏好；读取失败或尚未读回时按默认开启 */
  enabled: true,
});

/** 启动时读一次用户偏好（失败保持默认开启）。 */
export async function loadAgentCursorPref(): Promise<void> {
  try {
    agentCursorPref.enabled = await window.sqraft.prefs.agentCursor();
  } catch {
    agentCursorPref.enabled = true;
  }
}

/** 设置面板切换开关：写盘成功后才更新界面状态。 */
export async function setAgentCursorEnabled(enabled: boolean): Promise<boolean> {
  const next = await window.sqraft.prefs.setAgentCursor(enabled === true);
  agentCursorPref.enabled = next;
  return next;
}

/** 系统是否要求减弱动效（测试环境没有 matchMedia 时按否处理）。 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

/** 此刻能否播 Agent 光标动画：用户开着且系统没要求减弱动效。 */
export function agentCursorPlayable(): boolean {
  return agentCursorPref.enabled && !prefersReducedMotion();
}
