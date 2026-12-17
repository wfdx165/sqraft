import { describe, expect, it, vi } from "vitest";

/**
 * 快捷键全局分发的重复触发回归（`.scratch/logging/issues/02-save-race-fixes.md`）：
 * 按住 ⌘S 连发时，只有第一次按下分发执行——`action` 日志也不出现 repeat 的第二条。
 *
 * 模块顶层读 `localStorage` 与 `window`，所以先打桩再动态导入。
 */
type KeyHandler = (e: unknown) => void;

const storage = new Map<string, string>();
let handler: KeyHandler | null = null;
const logged: { level: string; event: string }[] = [];

vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});

vi.stubGlobal("window", {
  addEventListener: (_type: string, fn: KeyHandler) => {
    handler = fn;
  },
  removeEventListener: () => {
    handler = null;
  },
  sqraft: {
    app: {
      log: (level: string, event: string) => logged.push({ level, event }),
    },
  },
});

const { ACTIONS, GROUP_ORDER, installShortcuts, keyLabel, registerShortcuts } = await import("./shortcuts");
const { exportMatrixUi, exportPptxUi } = await import("./store");
const { settingsUi } = await import("./settings");

/** 造一个带 ⌘ 的字母键事件（只带分发路径会读到的字段）。 */
function metaKey(letter: string, repeat = false): KeyboardEvent {
  return {
    isComposing: false,
    repeat,
    key: letter.toLowerCase(),
    code: `Key${letter.toUpperCase()}`,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

/** ⌘/（固定设置入口）。 */
function metaSlash(): KeyboardEvent {
  return {
    isComposing: false,
    repeat: false,
    key: "/",
    code: "Slash",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe("键位显示", () => {
  it("面板文案走平台格式化；node 环境回退为 macOS", () => {
    expect(keyLabel("file.save")).toBe("⌘S");
  });

  it("快捷键表从注册表派生，分组顺序不变", () => {
    expect(ACTIONS.length).toBeGreaterThan(40);
    expect(ACTIONS.map((action) => action.id)).toContain("file.save");
    expect(ACTIONS.every((action) => action.default.length > 0)).toBe(true);
    expect(GROUP_ORDER).toEqual(["file", "mode", "tool", "edit", "component", "view", "other"]);
    expect(GROUP_ORDER).not.toContain("app");
  });
});

describe("按键的重复分发", () => {
  it("首次按下执行一次，后续 repeat 不再分发，日志也只有一条 action", () => {
    logged.length = 0;
    const run = vi.fn();
    const off = registerShortcuts({ "file.save": run });
    const uninstall = installShortcuts();

    handler!(metaKey("S", false));
    handler!(metaKey("S", true));
    handler!(metaKey("S", true));

    expect(run).toHaveBeenCalledTimes(1);
    expect(logged.filter((entry) => entry.event === "action")).toHaveLength(1);

    off();
    uninstall();
  });

  it("非 repeat 的常规键位照常分发（repeat 守卫不误伤）", () => {
    logged.length = 0;
    const run = vi.fn();
    const off = registerShortcuts({ "file.new": run });
    const uninstall = installShortcuts();

    handler!(metaKey("N", false));

    expect(run).toHaveBeenCalledTimes(1);
    expect(logged.filter((entry) => entry.event === "action")).toHaveLength(1);

    off();
    uninstall();
  });

  it("导出对话框打开时其余快捷键让位，关闭后恢复", () => {
    logged.length = 0;
    const run = vi.fn();
    const off = registerShortcuts({ "file.save": run });
    const uninstall = installShortcuts();
    exportPptxUi.open = true;
    try {
      handler!(metaKey("S", false));
      expect(run).not.toHaveBeenCalled();
    } finally {
      exportPptxUi.open = false;
    }

    handler!(metaKey("S", false));
    expect(run).toHaveBeenCalledTimes(1);

    off();
    uninstall();
  });

  it("导出对话框打开时 ⌘/ 也不再打开设置，关闭后恢复", () => {
    const uninstall = installShortcuts();
    settingsUi.open = false;
    try {
      for (const overlay of [exportMatrixUi, exportPptxUi]) {
        overlay.open = true;
        try {
          handler!(metaSlash());
          expect(settingsUi.open).toBe(false);
        } finally {
          overlay.open = false;
        }
      }
    } finally {
      settingsUi.open = false;
    }

    handler!(metaSlash());
    expect(settingsUi.open).toBe(true);
    expect(settingsUi.section).toBe("shortcuts");
    settingsUi.open = false;
    uninstall();
  });
});
