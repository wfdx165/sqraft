/**
 * 图标面板的 UI 状态：尺寸档与"替换模式"。
 *
 * 尺寸是这台机器的偏好（`localStorage`）；替换目标只在本次会话有效，
 * 切标签或目标被删后由面板在挂载/点击时校验并自动取消。
 */
import { reactive } from "vue";
import type { NodeId } from "@sqraft/core";
import { panelsUi } from "../focus";
import { ui } from "../store";
import { ICON_DEFAULT_SIZE, ICON_SIZES } from "./constants";

const SIZE_KEY = "sqraft.icons.size.v1";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function loadSize(): number {
  try {
    const raw = storage()?.getItem(SIZE_KEY);
    const value = Number(raw);
    return (ICON_SIZES as readonly number[]).includes(value) ? value : ICON_DEFAULT_SIZE;
  } catch {
    return ICON_DEFAULT_SIZE;
  }
}

export const iconPanelUi = reactive<{
  size: number;
  /** 非空 = 面板处于"替换选中图标"模式 */
  replaceFrameId: NodeId | null;
}>({
  size: loadSize(),
  replaceFrameId: null,
});

export function setIconSize(size: number): void {
  if (!(ICON_SIZES as readonly number[]).includes(size)) return;
  iconPanelUi.size = size;
  try {
    storage()?.setItem(SIZE_KEY, String(size));
  } catch {
    /* 写不进去只影响下次启动 */
  }
}

/** 右键「替换图标…」：展开左栏并切到图标标签。 */
export function beginIconReplace(frameId: NodeId): void {
  iconPanelUi.replaceFrameId = frameId;
  panelsUi.open = true;
  ui.tab = "icons";
}

export function cancelIconReplace(): void {
  iconPanelUi.replaceFrameId = null;
}
