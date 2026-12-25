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

// 载入时越界的宽度要被夹回范围
data.set("sqraft.panels.v1", JSON.stringify({ left: 100, right: 900 }));

const {
  panelWidths,
  panelsUi,
  persistPanelWidths,
  setPanelWidth,
  togglePanel,
  togglePanels,
  toggleAgentPanel,
  setAgentPanelOpen,
  ensurePanelOpen,
} = await import("./focus");

beforeEach(() => {
  panelWidths.left = 300;
  panelWidths.right = 276;
  panelsUi.left = true;
  panelsUi.right = true;
  panelsUi.agent = true;
});

describe("面板宽度", () => {
  it("读回越界值时夹到范围里", () => {
    setPanelWidth("left", 1000);
    expect(panelWidths.left).toBe(480);
    setPanelWidth("left", 10);
    expect(panelWidths.left).toBe(220);
    setPanelWidth("right", 999);
    expect(panelWidths.right).toBe(420);
    setPanelWidth("right", 0);
    expect(panelWidths.right).toBe(200);
  });

  it("写入 localStorage，读回能夹取", () => {
    panelWidths.left = 360;
    panelWidths.right = 240;
    persistPanelWidths();
    expect(JSON.parse(data.get("sqraft.panels.v1")!)).toEqual({ left: 360, right: 240 });
  });
});

describe("面板开关", () => {
  it("左右独立切换，互不影响", () => {
    togglePanel("left");
    expect(panelsUi).toEqual({ left: false, right: true, agent: true });
    togglePanel("right");
    expect(panelsUi).toEqual({ left: false, right: false, agent: true });
    togglePanel("left");
    expect(panelsUi).toEqual({ left: true, right: false, agent: true });
  });

  it("Agent 卡片独立切换，不影响左右面板", () => {
    toggleAgentPanel();
    expect(panelsUi).toEqual({ left: true, right: true, agent: false });
    setAgentPanelOpen(true);
    expect(panelsUi).toEqual({ left: true, right: true, agent: true });
  });

  it("全部面板只收起左栏与检查器，再展开恢复；Agent 卡片不受影响", () => {
    togglePanel("left");
    toggleAgentPanel();
    expect(panelsUi).toEqual({ left: false, right: true, agent: false });
    togglePanels();
    expect(panelsUi).toEqual({ left: false, right: false, agent: false });
    togglePanels();
    expect(panelsUi).toEqual({ left: false, right: true, agent: false });
  });

  it("Agent 卡片展开时点全部面板，Agent 仍保持显示", () => {
    expect(panelsUi).toEqual({ left: true, right: true, agent: true });
    togglePanels();
    expect(panelsUi).toEqual({ left: false, right: false, agent: true });
  });

  it("全部收起时再切左/右后，全部展开按最新记住的状态恢复", () => {
    togglePanel("left");
    togglePanels();
    expect(panelsUi).toEqual({ left: false, right: false, agent: true });
    ensurePanelOpen("left");
    togglePanels();
    expect(panelsUi).toEqual({ left: false, right: false, agent: true });
    togglePanels();
    expect(panelsUi).toEqual({ left: true, right: false, agent: true });
  });

  it("ensurePanelOpen 只展开指定一侧", () => {
    panelsUi.left = false;
    panelsUi.right = false;
    panelsUi.agent = false;
    ensurePanelOpen("right");
    expect(panelsUi).toEqual({ left: false, right: true, agent: false });
  });

  it("收起不改变记住的宽度", () => {
    togglePanels();
    expect(panelWidths.left).toBe(300);
    expect(panelWidths.right).toBe(276);
  });

  it("只落宽度、不落展开状态（重启总是展开）", () => {
    togglePanels();
    persistPanelWidths();
    expect(Object.keys(JSON.parse(data.get("sqraft.panels.v1")!)).sort()).toEqual(["left", "right"]);
  });
});
