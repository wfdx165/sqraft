/** 图标库的公共常量：面板、插入、MCP 入口共用，避免模块之间互相引用。 */

/** 面板里可选的尺寸档；24 是 Lucide 的原生网格。 */
export const ICON_SIZES = [16, 20, 24, 32, 48] as const;
export const ICON_DEFAULT_SIZE = 24;
/** 与 Lucide 默认观感一致；缩放节点不改变描边宽度。 */
export const ICON_STROKE = 2;
/** 默认字面量颜色；用户可以在检查器里换成 Token。 */
export const ICON_DEFAULT_COLOR = "#111827";
/** 图标 frame 的名字前缀：替换、识别与图层命名都用它。 */
export const ICON_NAME_PREFIX = "icon/";
