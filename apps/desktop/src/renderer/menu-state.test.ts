import { describe, expect, it } from "vitest";
import { menuStateOf } from "./menu-state";

describe("菜单状态映射", () => {
  it("presenting 归一成布尔：null = 不在演示，对象 = 在演示", () => {
    expect(menuStateOf(true, null, true, false, false)).toEqual({
      docOpen: true,
      presenting: false,
      signedIn: true,
      readOnly: false,
      locked: false,
    });
    expect(menuStateOf(true, { pageId: "page-1", scroll: 0, stack: [] }, true, false, false)).toEqual({
      docOpen: true,
      presenting: true,
      signedIn: true,
      readOnly: false,
      locked: false,
    });
  });

  it("docOpen / signedIn / readOnly / locked 都归一成布尔", () => {
    expect(menuStateOf(false, null, false, false, false)).toEqual({
      docOpen: false,
      presenting: false,
      signedIn: false,
      readOnly: false,
      locked: false,
    });
    const state = menuStateOf(true, null, true, true, true);
    expect(typeof state.docOpen).toBe("boolean");
    expect(typeof state.presenting).toBe("boolean");
    expect(typeof state.signedIn).toBe("boolean");
    expect(typeof state.readOnly).toBe("boolean");
    expect(typeof state.locked).toBe("boolean");
  });
});
