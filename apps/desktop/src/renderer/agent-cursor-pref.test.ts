import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function stubWindow(options: { reducedMotion?: boolean; pref?: boolean } = {}) {
  const setAgentCursor = vi.fn(async (enabled: boolean) => enabled);
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({ matches: options.reducedMotion === true && query.includes("prefers-reduced-motion") }),
    sqraft: {
      prefs: {
        agentCursor: vi.fn(async () => options.pref !== false),
        setAgentCursor,
      },
    },
  });
  return { setAgentCursor };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Agent 光标开关", () => {
  it("缺省开启；系统减弱动效时降级为不播放", async () => {
    stubWindow();
    const { agentCursorPlayable, agentCursorPref, loadAgentCursorPref } = await import("./agent-cursor-pref");
    expect(agentCursorPref.enabled).toBe(true);
    expect(agentCursorPlayable()).toBe(true);
    await loadAgentCursorPref();
    expect(agentCursorPref.enabled).toBe(true);
    expect(agentCursorPlayable()).toBe(true);
  });

  it("主进程偏好为关时默认不播", async () => {
    stubWindow({ pref: false });
    const { agentCursorPlayable, loadAgentCursorPref } = await import("./agent-cursor-pref");
    await loadAgentCursorPref();
    expect(agentCursorPlayable()).toBe(false);
  });

  it("系统开启减弱动效时不播（即使开关是开的）", async () => {
    stubWindow({ reducedMotion: true });
    const { agentCursorPlayable, prefersReducedMotion } = await import("./agent-cursor-pref");
    expect(prefersReducedMotion()).toBe(true);
    expect(agentCursorPlayable()).toBe(false);
  });

  it("读取失败保持默认开启", async () => {
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
      sqraft: { prefs: { agentCursor: vi.fn(async () => Promise.reject(new Error("boom"))) } },
    });
    const { agentCursorPref, loadAgentCursorPref } = await import("./agent-cursor-pref");
    await loadAgentCursorPref();
    expect(agentCursorPref.enabled).toBe(true);
  });

  it("切换开关写回主进程后才更新界面状态", async () => {
    const { setAgentCursor } = stubWindow();
    const { agentCursorPref, setAgentCursorEnabled } = await import("./agent-cursor-pref");
    setAgentCursor.mockImplementationOnce(async () => false);
    await expect(setAgentCursorEnabled(false)).resolves.toBe(false);
    expect(setAgentCursor).toHaveBeenCalledWith(false);
    expect(agentCursorPref.enabled).toBe(false);
  });
});
