import { describe, expect, it } from "vitest";
import { ICON_CATEGORY_IDS, requiresTabId, toMCPManifest, toOpenAITools, tools } from "../src";

/**
 * 工具清单的 `tabId` 契约。
 *
 * `tabId` 由 `tools.ts` 统一注入，桌面宿主在分派前校验它等于当前活动标签；
 * 这里锁住"哪些工具带、排在哪个位置"，防止新增工具或改白名单时静默漏掉。
 */

const TAB_FREE = new Set([
  "app_info",
  "app_state",
  "search_icons",
  "list_files",
  "read_file",
  "write_file",
]);
const AGENT_ONLY = new Set(["list_files", "read_file", "write_file"]);

describe("工具清单的目标标签契约", () => {
  it("除 tabId 豁免工具外，每个工具都有 tabId 且排在 required 首位", () => {
    for (const tool of tools) {
      const schema = tool.input_schema as { properties?: Record<string, unknown>; required?: string[] };
      if (TAB_FREE.has(tool.name)) {
        expect(schema.properties?.tabId, tool.name).toBeUndefined();
        continue;
      }
      expect(schema.properties?.tabId, tool.name).toBeDefined();
      expect(schema.required?.[0], tool.name).toBe("tabId");
    }
  });

  it("MCP 清单与工具数组同源，但排除只给内置 Agent 的文件工具", () => {
    const manifest = toMCPManifest();
    expect(manifest.map((tool) => tool.name)).toEqual(
      tools.filter((tool) => !AGENT_ONLY.has(tool.name)).map((tool) => tool.name),
    );
    for (const name of AGENT_ONLY) {
      expect(tools.some((tool) => tool.name === name), name).toBe(true);
      expect(manifest.some((tool) => tool.name === name), name).toBe(false);
    }
    const create = manifest.find((tool) => tool.name === "create_node");
    expect(create).toBeDefined();
    const schema = create!.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
    expect(schema.properties?.tabId).toBeDefined();
    expect(schema.required?.[0]).toBe("tabId");
  });

  it("OpenAI 工具导出包含只给内置 Agent 的文件工具", () => {
    const openai = toOpenAITools();
    for (const name of AGENT_ONLY) {
      expect(openai.some((tool) => tool.function.name === name), name).toBe(true);
    }
  });

  it("search_icons 的分类枚举来自共享清单", () => {
    const tool = tools.find((item) => item.name === "search_icons");
    expect(tool).toBeDefined();
    const schema = tool!.input_schema as { properties?: Record<string, { enum?: string[] }> };
    expect(schema.properties?.category?.enum).toEqual([...ICON_CATEGORY_IDS]);
  });

  it("工具描述引导最小调用（tabId / 选区 / 截图 / 局部更新）", () => {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const read = byName.get("read_document")!;
    const tabDescription = (read.input_schema as { properties: { tabId: { description: string } } }).properties.tabId
      .description;
    expect(tabDescription).toContain("Active tab id");
    expect(tabDescription).toContain("不必为此额外调用 app_state");
    expect(byName.get("get_selection")!.description).toContain("不要重复调用");
    expect(byName.get("update_node")!.description).toContain("只传需要修改的字段");
    expect(byName.get("screenshot")!.description).toContain("不要为了自检再截图");
    expect(byName.get("app_state")!.description).toContain("不必为了 tabId 调用本工具");
  });

  it("requiresTabId 只对文档类工具为真，未知工具为假", () => {
    expect(requiresTabId("read_document")).toBe(true);
    expect(requiresTabId("create_node")).toBe(true);
    expect(requiresTabId("screenshot")).toBe(true);
    expect(requiresTabId("app_state")).toBe(false);
    expect(requiresTabId("app_info")).toBe(false);
    for (const name of AGENT_ONLY) expect(requiresTabId(name), name).toBe(false);
    // 未知工具交给执行器报「未知工具」，不要在参数校验之前被拦成缺 tabId
    expect(requiresTabId("nope")).toBe(false);
  });
});
