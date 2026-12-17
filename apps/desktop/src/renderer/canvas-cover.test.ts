import { beforeEach, describe, expect, it, vi } from "vitest";

/** store / settings 模块顶层会碰 localStorage 与 window.sqraft，先打桩再动态导入。 */
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});
vi.stubGlobal("window", {
  addEventListener: () => {},
  removeEventListener: () => {},
  sqraft: { platform: "darwin", app: { log: () => {} } },
});

const { aboutUi, canvasCovered, shortcutsSheetUi } = await import("./canvas-cover");
const { settingsUi } = await import("./settings");
const { paletteUi } = await import("./palette");
const { exportMatrixUi, exportPptxUi, ui } = await import("./store");
const { contextMenu } = await import("./context-menu");
const { tokenPicker } = await import("./token-picker");

const flags: { name: string; get: () => boolean; set: (open: boolean) => void }[] = [
  { name: "settings", get: () => settingsUi.open, set: (open) => (settingsUi.open = open) },
  { name: "palette", get: () => paletteUi.open, set: (open) => (paletteUi.open = open) },
  { name: "exportMatrix", get: () => exportMatrixUi.open, set: (open) => (exportMatrixUi.open = open) },
  { name: "exportPptx", get: () => exportPptxUi.open, set: (open) => (exportPptxUi.open = open) },
  { name: "about", get: () => aboutUi.open, set: (open) => (aboutUi.open = open) },
  { name: "shortcutsSheet", get: () => shortcutsSheetUi.open, set: (open) => (shortcutsSheetUi.open = open) },
  { name: "contextMenu", get: () => contextMenu.open, set: (open) => (contextMenu.open = open) },
  { name: "tokenPicker", get: () => tokenPicker.open, set: (open) => (tokenPicker.open = open) },
  {
    name: "presenter",
    get: () => Boolean(ui.presenter),
    set: (open) => {
      ui.presenter = open ? { pageId: "p1", scroll: 0, stack: [] } : null;
    },
  },
];

beforeEach(() => {
  for (const flag of flags) flag.set(false);
});

describe("画布被模态遮住判定", () => {
  it("没有弹层时不遮挡", () => {
    expect(canvasCovered()).toBe(false);
  });

  it("任一模态 / 浮层 / 演示打开都算遮挡", () => {
    for (const flag of flags) {
      flag.set(true);
      expect(canvasCovered(), flag.name).toBe(true);
      expect(flag.get(), flag.name).toBe(true);
      flag.set(false);
      expect(canvasCovered(), `${flag.name} closed`).toBe(false);
    }
  });
});
