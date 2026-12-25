/**
 * 内置 Agent 完成时的系统桌面通知（只在窗口未聚焦时由渲染层触发）。
 *
 * - 标题/正文由渲染层按当前界面语言生成，主进程只做长度裁剪与发送；
 * - 点击通知：恢复并聚焦主窗口，再通知渲染层切到对应标签、展开 Agent 面板；
 * - 日志只记 tabId，不记正文（可能包含对话摘要）。
 */
import { BrowserWindow, Notification, ipcMain } from "electron";
import { CHANNELS, type AgentNotifyPayload } from "../shared/ipc";
import { logApp } from "./mcp/log";

/** Notification 对象被 GC 后点击回调可能丢失，这里保留到关闭为止。 */
const live = new Set<Notification>();

function textOf(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parsePayload(raw: unknown): AgentNotifyPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Partial<AgentNotifyPayload>;
  const tabId = textOf(input.tabId, 80);
  const title = textOf(input.title, 120);
  const body = textOf(input.body, 400);
  if (!tabId || !title) return null;
  return { tabId, title, body };
}

function focusWindowOf(sender: Electron.WebContents): BrowserWindow | undefined {
  const win = BrowserWindow.fromWebContents(sender);
  if (win && !win.isDestroyed()) return win;
  const fallback = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed());
  return fallback;
}

function showNotification(payload: AgentNotifyPayload, sender: Electron.WebContents): boolean {
  if (!Notification.isSupported()) return false;
  const notification = new Notification({ title: payload.title, body: payload.body });
  live.add(notification);
  const release = (): void => {
    live.delete(notification);
  };
  notification.on("close", release);
  notification.on("failed", () => {
    release();
    logApp("warn", "agent notify failed", { tabId: payload.tabId });
  });
  notification.on("click", () => {
    const win = focusWindowOf(sender);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (!win.webContents.isDestroyed()) {
        win.webContents.send(CHANNELS.appAgentNotifyClick, payload.tabId);
      }
    }
    logApp("info", "agent notify clicked", { tabId: payload.tabId });
    release();
  });
  notification.show();
  logApp("info", "agent notify shown", { tabId: payload.tabId });
  return true;
}

export function registerAgentNotifyChannels(): void {
  ipcMain.handle(CHANNELS.appAgentNotify, (event, raw: unknown): boolean => {
    const payload = parsePayload(raw);
    if (!payload) return false;
    return showNotification(payload, event.sender);
  });
}
