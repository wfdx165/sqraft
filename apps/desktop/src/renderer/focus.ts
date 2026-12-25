/**
 * 工作台的面板开关（ADR-0041 经 ADR-0054 修订）。
 *
 * - `panelWidths`：左右栏宽度，每台机器一份，存 `localStorage`（不需要 IPC）；
 * - `panelsUi`：左右面板是否展开。窗口级、不按标签记、**不跨启动记忆**；
 * - 「全部面板」收起时记住收起前的左右状态，再次展开时恢复（只存内存）。
 */
import { reactive } from "vue";

export type PanelSide = "left" | "right";

const STORAGE_KEY = "sqraft.panels.v1";
const LIMITS = {
  left: { min: 220, max: 480, def: 300 },
  right: { min: 200, max: 420, def: 276 },
} as const;

function clampWidth(side: PanelSide, value: unknown): number {
  const limit = LIMITS[side];
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : limit.def;
  return Math.round(Math.min(limit.max, Math.max(limit.min, numeric)));
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // 隐私模式下访问 localStorage 会抛
    return null;
  }
}

function loadWidths(): { left: number; right: number } {
  try {
    const raw = store()?.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { left?: unknown; right?: unknown }) : {};
    return { left: clampWidth("left", parsed.left), right: clampWidth("right", parsed.right) };
  } catch {
    return { left: LIMITS.left.def, right: LIMITS.right.def };
  }
}

export const panelWidths = reactive(loadWidths());

export function setPanelWidth(side: PanelSide, value: number): void {
  panelWidths[side] = clampWidth(side, value);
}

export function persistPanelWidths(): void {
  try {
    store()?.setItem(STORAGE_KEY, JSON.stringify({ left: panelWidths.left, right: panelWidths.right }));
  } catch {
    /* 写不进去不影响本次会话 */
  }
}

/** 面板是否展开：左栏、检查器、右下角 Agent 卡片；重启默认全部显示，所以不落盘。 */
export const panelsUi = reactive({ left: true, right: true, agent: true });

/** 「全部面板」收起前记住的左栏 / 检查器状态（只在内存里）；Agent 卡片不参与。 */
let remembered: { left: boolean; right: boolean } = { left: true, right: true };

export function panelOpen(side: PanelSide): boolean {
  return panelsUi[side];
}

export function setPanelOpen(side: PanelSide, open: boolean): void {
  panelsUi[side] = open;
  if (open) {
    remembered = { left: panelsUi.left, right: panelsUi.right };
  }
}

/** 单侧开关：只影响指定一侧。 */
export function togglePanel(side: PanelSide): void {
  setPanelOpen(side, !panelsUi[side]);
}

/** 只展开某一侧，不改变另一侧。 */
export function ensurePanelOpen(side: PanelSide): void {
  if (!panelsUi[side]) setPanelOpen(side, true);
}

export function setAgentPanelOpen(open: boolean): void {
  panelsUi.agent = open;
}

/** 顶栏 Agent 按钮 / 视图菜单 / 快捷键：只切换左下角 Agent 卡片。 */
export function toggleAgentPanel(): void {
  setAgentPanelOpen(!panelsUi.agent);
}

/** `⌘\` / 视图菜单「全部面板」：只管理左栏与检查器；Agent 卡片不受影响。 */
export function togglePanels(): void {
  if (panelsUi.left || panelsUi.right) {
    remembered = { left: panelsUi.left, right: panelsUi.right };
    panelsUi.left = false;
    panelsUi.right = false;
    return;
  }
  const restore = remembered.left || remembered.right ? remembered : { left: true, right: true };
  panelsUi.left = restore.left;
  panelsUi.right = restore.right;
}
