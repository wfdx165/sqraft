import { describe, expect, it } from "vitest";
import { handlers, MUTATING_TOOLS, READ_ONLY_TOOLS } from "../src/handlers";

describe("只读写工具集合", () => {
  it("默认包含所有非只读 handler（fail-closed）", () => {
    for (const name of Object.keys(handlers)) {
      const readOnly = READ_ONLY_TOOLS.has(name);
      const mutating = MUTATING_TOOLS.has(name);
      expect(readOnly !== mutating, name).toBe(true);
    }
  });

  it("组件集合、变体与字体导入都属于写工具", () => {
    for (const name of ["create_component_set", "add_variant", "import_font"]) {
      expect(READ_ONLY_TOOLS.has(name), name).toBe(false);
      expect(MUTATING_TOOLS.has(name), name).toBe(true);
    }
  });

  it("只读白名单保持明确快照", () => {
    expect([...READ_ONLY_TOOLS].sort()).toEqual(
      [
        "app_info",
        "app_state",
        "audit_props",
        "export_as",
        "get_selection",
        "get_tokens",
        "inspect_layout",
        "list_interactions",
        "read_document",
        "screenshot",
        "search_icons",
        "search_nodes",
      ].sort(),
    );
  });
});
