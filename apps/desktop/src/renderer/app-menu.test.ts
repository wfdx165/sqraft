import { describe, expect, it, vi } from "vitest";
import type { AppMenuItem } from "../shared/ipc";
import { toContextMenuItems } from "./app-menu";

describe("应用菜单模型转自绘菜单项", () => {
  it("把独立分隔线折叠到下一项，去掉首尾悬空分隔线并递归子菜单", () => {
    const invoke = vi.fn();
    const model: AppMenuItem[] = [
      { label: "", separator: true },
      {
        label: "文件",
        children: [
          { label: "新建", hint: "Ctrl+N", action: { kind: "command", id: "file.new" } },
          { label: "", separator: true },
          { label: "", separator: true },
          { label: "保存", disabled: true, action: { kind: "command", id: "file.save" } },
          { label: "", separator: true },
        ],
      },
      { label: "", separator: true },
      { label: "退出", action: { kind: "quit" } },
      { label: "", separator: true },
    ];
    const items = toContextMenuItems(model, invoke);
    expect(items.map((item) => item.label)).toEqual(["文件", "退出"]);
    expect(items[0].separator).toBeUndefined();
    expect(items[1].separator).toBe(true);
    const children = items[0].children ?? [];
    expect(children.map((item) => item.label)).toEqual(["新建", "保存"]);
    expect(children[0].separator).toBeUndefined();
    expect(children[0].hint).toBe("Ctrl+N");
    expect(children[1].separator).toBe(true);
    expect(children[1].disabled).toBe(true);
    children[0].run?.();
    expect(invoke).toHaveBeenCalledWith({ kind: "command", id: "file.new" });
  });

  it("没有动作也没有子菜单的项不产生可执行回调", () => {
    const items = toContextMenuItems([{ label: "（暂无）", disabled: true }], vi.fn());
    expect(items[0].run).toBeUndefined();
    expect(items[0].disabled).toBe(true);
  });
});
