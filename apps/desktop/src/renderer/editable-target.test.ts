// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { isEditableEventTarget } from "./editable-target";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("画布全局监听需要忽略的输入类目标", () => {
  it("原生输入控件返回 true", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    document.body.append(input, textarea, select);
    expect(isEditableEventTarget(input)).toBe(true);
    expect(isEditableEventTarget(textarea)).toBe(true);
    expect(isEditableEventTarget(select)).toBe(true);
  });

  it("contenteditable 编辑器及其内部 chip 返回 true", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const chip = document.createElement("span");
    chip.setAttribute("contenteditable", "false");
    chip.textContent = "@a.md";
    editor.append(chip);
    document.body.append(editor);
    expect(isEditableEventTarget(editor)).toBe(true);
    expect(isEditableEventTarget(chip)).toBe(true);
  });

  it("Agent 面板内任意元素返回 true，普通元素与空目标返回 false", () => {
    const panel = document.createElement("div");
    panel.className = "agent-panel";
    const button = document.createElement("button");
    panel.append(button);
    const outside = document.createElement("div");
    document.body.append(panel, outside);
    expect(isEditableEventTarget(button)).toBe(true);
    expect(isEditableEventTarget(outside)).toBe(false);
    expect(isEditableEventTarget(null)).toBe(false);
    expect(isEditableEventTarget(window)).toBe(false);
  });
});
