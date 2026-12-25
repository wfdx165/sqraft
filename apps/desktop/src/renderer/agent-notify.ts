/**
 * 内置 Agent 完成提醒的状态与判断：
 * - `agentNotifyUi.unread`：按标签记录「已完成但还没看过」的结果，聚合为顶栏 Agent 按钮完成点；
 * - `shouldNotifyCompletion`：只在结果不可见（切标签 / 面板收起 / 窗口失焦）时提醒；
 * - 系统通知只在窗口未聚焦时发送。
 */
import { reactive } from "vue";

export type AgentCompletionKind = "done" | "error";

export interface AgentCompletionVisibility {
  activeTabId: string;
  panelOpen: boolean;
  windowFocused: boolean;
}

export const agentNotifyUi = reactive({
  unread: {} as Record<string, AgentCompletionKind>,
});

export function shouldNotifyCompletion(tabId: string, visibility: AgentCompletionVisibility): boolean {
  if (!visibility.windowFocused) return true;
  return !(visibility.panelOpen && visibility.activeTabId === tabId);
}

export function useSystemNotification(windowFocused: boolean): boolean {
  return !windowFocused;
}

export function markAgentUnread(tabId: string, kind: AgentCompletionKind): void {
  agentNotifyUi.unread = { ...agentNotifyUi.unread, [tabId]: kind };
}

export function clearAgentUnread(tabId?: string): void {
  if (!tabId) {
    if (Object.keys(agentNotifyUi.unread).length > 0) agentNotifyUi.unread = {};
    return;
  }
  if (!(tabId in agentNotifyUi.unread)) return;
  const next = { ...agentNotifyUi.unread };
  delete next[tabId];
  agentNotifyUi.unread = next;
}

export function hasUnreadAgent(tabId?: string): boolean {
  if (tabId) return tabId in agentNotifyUi.unread;
  return Object.keys(agentNotifyUi.unread).length > 0;
}

/** 把助手回复压成一行短摘要，用于系统通知正文。 */
export function summarizeAssistantReply(text: string, limit = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
