import { beforeEach, describe, expect, it } from "vitest";
import {
  agentNotifyUi,
  clearAgentUnread,
  hasUnreadAgent,
  markAgentUnread,
  shouldNotifyCompletion,
  summarizeAssistantReply,
  useSystemNotification,
} from "./agent-notify";

beforeEach(() => {
  clearAgentUnread();
});

describe("Agent 完成提醒判断", () => {
  it("正在看当前标签且面板展开、窗口聚焦时不提醒", () => {
    expect(
      shouldNotifyCompletion("t1", { activeTabId: "t1", panelOpen: true, windowFocused: true }),
    ).toBe(false);
  });

  it("切到别的标签 / 面板收起 / 窗口失焦都提醒", () => {
    expect(
      shouldNotifyCompletion("t1", { activeTabId: "t2", panelOpen: true, windowFocused: true }),
    ).toBe(true);
    expect(
      shouldNotifyCompletion("t1", { activeTabId: "t1", panelOpen: false, windowFocused: true }),
    ).toBe(true);
    expect(
      shouldNotifyCompletion("t1", { activeTabId: "t1", panelOpen: true, windowFocused: false }),
    ).toBe(true);
    expect(
      shouldNotifyCompletion("t1", { activeTabId: "t2", panelOpen: false, windowFocused: false }),
    ).toBe(true);
  });

  it("只有窗口未聚焦时才发系统通知", () => {
    expect(useSystemNotification(false)).toBe(true);
    expect(useSystemNotification(true)).toBe(false);
  });

  it("未读完成点按标签记录并聚合；只清除被查看的那个标签", () => {
    expect(hasUnreadAgent()).toBe(false);
    markAgentUnread("t1", "done");
    markAgentUnread("t2", "error");
    expect(hasUnreadAgent()).toBe(true);
    expect(hasUnreadAgent("t1")).toBe(true);
    expect(agentNotifyUi.unread).toEqual({ t1: "done", t2: "error" });
    clearAgentUnread("t1");
    expect(hasUnreadAgent("t1")).toBe(false);
    expect(hasUnreadAgent("t2")).toBe(true);
    expect(hasUnreadAgent()).toBe(true);
    clearAgentUnread();
    expect(hasUnreadAgent()).toBe(false);
  });

  it("系统通知摘要压成一行并截断", () => {
    expect(summarizeAssistantReply("  第一行\n第二行  ")).toBe("第一行 第二行");
    const long = "x".repeat(200);
    expect(summarizeAssistantReply(long, 80)).toBe(`${"x".repeat(80)}…`);
  });
});
