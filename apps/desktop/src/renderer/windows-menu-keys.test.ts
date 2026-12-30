import { describe, expect, it } from "vitest";
import { windowsMenuKeyAction, type MenuKeyEventLike } from "./windows-menu-keys";

function key(patch: Partial<MenuKeyEventLike> & { key: string }): MenuKeyEventLike {
  return { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...patch };
}

describe("Windows 菜单加速键", () => {
  it("F11 全屏、Ctrl+, 设置、Ctrl+Shift+W 关闭窗口", () => {
    expect(windowsMenuKeyAction(key({ key: "F11" }), "win32")).toEqual({ kind: "toggleFullscreen" });
    expect(windowsMenuKeyAction(key({ key: ",", ctrlKey: true }), "win32")).toEqual({
      kind: "command",
      id: "app.settings",
    });
    expect(windowsMenuKeyAction(key({ key: "W", ctrlKey: true, shiftKey: true }), "win32")).toEqual({
      kind: "closeWindow",
    });
  });

  it("带多余修饰键或普通按键不触发", () => {
    expect(windowsMenuKeyAction(key({ key: "F11", altKey: true }), "win32")).toBeNull();
    expect(windowsMenuKeyAction(key({ key: ",", ctrlKey: true, shiftKey: true }), "win32")).toBeNull();
    expect(windowsMenuKeyAction(key({ key: "w", ctrlKey: true }), "win32")).toBeNull();
    expect(windowsMenuKeyAction(key({ key: "F12" }), "win32")).toBeNull();
    expect(windowsMenuKeyAction(key({ key: "F11" }), "darwin")).toBeNull();
  });
});
