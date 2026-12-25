import { beforeEach, describe, expect, it, vi } from "vitest";

const data = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => {
    data.set(key, String(value));
  },
  removeItem: (key: string) => {
    data.delete(key);
  },
});

data.set("sqraft.agent-panel.v1", JSON.stringify({ width: 9999, height: 100 }));

const {
  AGENT_PANEL_STORAGE_KEY,
  agentPanelSize,
  agentPanelPosition,
  clearAgentPanelPosition,
  maxAgentPanelHeight,
  maxAgentPanelWidth,
  persistAgentPanelSize,
  setAgentPanelPosition,
  setAgentPanelSize,
} = await import("./agent-panel-size");

beforeEach(() => {
  agentPanelSize.width = 360;
  agentPanelSize.height = 480;
  clearAgentPanelPosition();
});

describe("Agent 浮动面板尺寸", () => {
  it("setAgentPanelSize 夹取宽高并写盘", () => {
    setAgentPanelSize(100, 10);
    expect(agentPanelSize).toMatchObject({ width: 300, height: 320 });
    setAgentPanelSize(900, 1200);
    expect(agentPanelSize).toMatchObject({ width: 520, height: 1200 });
    setAgentPanelPosition(123.4, -20.6);
    expect(agentPanelPosition).toEqual({ x: 123, y: -21 });
    persistAgentPanelSize();
    expect(JSON.parse(data.get(AGENT_PANEL_STORAGE_KEY)!)).toEqual({ width: 520, height: 1200, x: 123, y: -21 });
  });

  it("清空自定义位置回到默认锚点", () => {
    setAgentPanelPosition(10, 20);
    clearAgentPanelPosition();
    persistAgentPanelSize();
    expect(JSON.parse(data.get(AGENT_PANEL_STORAGE_KEY)!)).toEqual({ width: 360, height: 480, x: null, y: null });
  });

  it("按视口与右侧面板偏移计算最大宽高", () => {
    expect(maxAgentPanelWidth(1280, 14)).toBe(520);
    expect(maxAgentPanelWidth(960, 304)).toBe(520);
    expect(maxAgentPanelWidth(700, 200)).toBe(486);
    expect(maxAgentPanelWidth(500, 400)).toBe(300);
    expect(maxAgentPanelHeight(900)).toBe(736);
    expect(maxAgentPanelHeight(600)).toBe(481);
  });
});
