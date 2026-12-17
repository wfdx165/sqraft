/**
 * 画布是否被模态遮住：被遮住时不播 Agent 光标动画（不抢焦点、不积压、不在背后动）。
 * 收口到一处，避免新增弹层时各调用点各写一份列表。
 */
import { reactive } from "vue";
import { contextMenu } from "./context-menu";
import { paletteUi } from "./palette";
import { settingsUi } from "./settings";
import { exportMatrixUi, exportPptxUi, ui } from "./store";
import { tokenPicker } from "./token-picker";

/** 「关于」面板（原 App.vue 局部 ref） */
export const aboutUi = reactive({ open: false });
/** `?` 快捷键速查浮层（原 ShortcutsOverlay 局部 ref） */
export const shortcutsSheetUi = reactive({ open: false });

/** 当前是否有模态 / 浮层盖在画布上（含演示模式）。 */
export function canvasCovered(): boolean {
  return (
    settingsUi.open ||
    paletteUi.open ||
    exportMatrixUi.open ||
    exportPptxUi.open ||
    aboutUi.open ||
    shortcutsSheetUi.open ||
    contextMenu.open ||
    tokenPicker.open ||
    Boolean(ui.presenter)
  );
}
