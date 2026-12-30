/**
 * 最近打开与应用级"请求打开某个文件"的中转。
 * 打开请求可能来自：最近菜单、拖拽、双击文件（open-file）、第二实例的命令行参数。
 */
import { app, BrowserWindow } from "electron";
import { join } from "node:path";
import type { GradientValue } from "@sqraft/core";
import type { LanguagePreference } from "../shared/i18n";
import { CHANNELS, type ExportSettings } from "../shared/ipc";
import {
  MAX_GRADIENT_PRESETS,
  addRecent,
  loadPreferences,
  normalizeExportSettings,
  removeRecent,
  sanitizeGradientPresets,
  savePreferences,
  type McpPreferences,
  type Preferences,
  type UpdatePreferences,
  type WindowBounds,
} from "./preferences";
import type { StoredNetworkPreferences } from "./net/config";
import { setRecentFiles } from "./menu";

let recent: string[] = [];
let preferences: Preferences = { recentFiles: [] };
let pendingPath: string | null = null;
/** 账号门：未登录 / 锁定时由账号控制器接管（排队或拒绝）。 */
export type OpenGate = (path: string) => boolean;
let openGate: OpenGate | null = null;

export function setOpenGate(gate: OpenGate | null): void {
  openGate = gate;
}

function preferencesFile(): string {
  return join(app.getPath("userData"), "preferences.json");
}

export async function initRecentFiles(): Promise<void> {
  preferences = await loadPreferences(preferencesFile());
  recent = preferences.recentFiles;
  setRecentFiles(recent);
}

export function currentPreferences(): Preferences {
  return preferences;
}

/**
 * 更新 MCP 端口偏好：`null` 表示删除该字段。
 * 显式端口与自动模式记住的端口分开存，互不覆盖。
 */
export async function updateMcpPreferences(patch: {
  port?: number | null;
  autoPort?: number | null;
  agentCursor?: boolean;
}): Promise<void> {
  const next: McpPreferences = { ...(preferences.mcp ?? {}) };
  if (patch.port === null) delete next.port;
  else if (patch.port !== undefined) next.port = patch.port;
  if (patch.autoPort === null) delete next.autoPort;
  else if (patch.autoPort !== undefined) next.autoPort = patch.autoPort;
  if (patch.agentCursor !== undefined) next.agentCursor = patch.agentCursor;
  preferences = { ...preferences, mcp: next };
  await savePreferences(preferencesFile(), preferences);
}

/** Agent 光标开关：缺省开启（`mcp.agentCursor !== false`）。 */
export function agentCursorPreference(): boolean {
  return preferences.mcp?.agentCursor !== false;
}

export async function setAgentCursorPreference(enabled: boolean): Promise<boolean> {
  await updateMcpPreferences({ agentCursor: enabled });
  return enabled;
}

export async function saveWindowBounds(bounds: WindowBounds): Promise<void> {
  preferences = { ...preferences, window: bounds };
  await savePreferences(preferencesFile(), preferences);
}

/** 语言偏好：`auto` 也显式写盘，避免"没字段 = auto"与"用户主动选 auto"混淆。 */
export async function updateLanguagePreference(language: LanguagePreference): Promise<void> {
  preferences = { ...preferences, language };
  await savePreferences(preferencesFile(), preferences);
}

/** 更新状态偏好：字段传 `undefined` 表示删除该字段。 */
export function updatePreferences(): UpdatePreferences {
  return { ...(preferences.update ?? {}) };
}

export async function patchUpdatePreferences(patch: Partial<UpdatePreferences>): Promise<void> {
  const next: UpdatePreferences = { ...(preferences.update ?? {}) };
  for (const key of Object.keys(patch) as (keyof UpdatePreferences)[]) {
    const value = patch[key];
    if (value === undefined) delete next[key];
    else (next as Record<string, unknown>)[key] = value;
  }
  preferences = { ...preferences, update: next };
  await savePreferences(preferencesFile(), preferences);
}

/** 网络代理偏好：密码字段是 safeStorage 密文，读写都在主进程（ADR-0050）。 */
export function networkPreferences(): StoredNetworkPreferences {
  return { ...(preferences.network ?? {}) };
}

export async function patchNetworkPreferences(next: StoredNetworkPreferences): Promise<void> {
  preferences = { ...preferences, network: next };
  await savePreferences(preferencesFile(), preferences);
}

/** 用户渐变预设（渲染层负责语义校验；这里只夹上限并落盘）。 */
export function gradientPresetPreferences(): GradientValue[] {
  return sanitizeGradientPresets(preferences.gradientPresets);
}

export async function setGradientPresetPreferences(list: unknown): Promise<GradientValue[]> {
  const next = sanitizeGradientPresets(list).slice(0, MAX_GRADIENT_PRESETS);
  preferences = { ...preferences, gradientPresets: next };
  await savePreferences(preferencesFile(), preferences);
  return next;
}

/** 多倍率导出的设置（缺省 1×+2×，不带 SVG）。 */
export function exportPreferences(): ExportSettings {
  return normalizeExportSettings(preferences.export);
}

export async function patchExportPreferences(patch: Partial<ExportSettings>): Promise<void> {
  const next = normalizeExportSettings({ ...preferences.export, ...patch });
  preferences = { ...preferences, export: next };
  await savePreferences(preferencesFile(), preferences);
}

export function listRecentFiles(): string[] {
  return recent;
}

/** 记录一次成功打开/保存的路径：置顶、去重、截断，并写盘。 */
export async function touchRecentFile(path: string): Promise<void> {
  recent = addRecent(recent, path);
  setRecentFiles(recent);
  if (process.platform === "darwin") app.addRecentDocument(path);
  preferences = { ...preferences, recentFiles: recent };
  await savePreferences(preferencesFile(), preferences);
}

/** 从最近列表整体清空（欢迎页的「清空」）：菜单、偏好与 macOS 最近文档一起清。 */
export async function clearRecentFiles(): Promise<void> {
  if (recent.length === 0) return;
  recent = [];
  setRecentFiles(recent);
  if (process.platform === "darwin") app.clearRecentDocuments();
  preferences = { ...preferences, recentFiles: [] };
  await savePreferences(preferencesFile(), preferences);
}

/** 从最近列表剔除（文件已被删除/移动时自愈）。 */
export async function forgetRecentFile(path: string): Promise<void> {
  recent = removeRecent(recent, path);
  setRecentFiles(recent);
  if (process.platform === "darwin" && recent.length === 0) app.clearRecentDocuments();
  preferences = { ...preferences, recentFiles: recent };
  await savePreferences(preferencesFile(), preferences);
}

/** 让当前窗口打开某个文件；窗口还没建好时先缓存，加载完成后再发。 */
export function requestOpen(path: string): boolean {
  if (openGate && !openGate(path)) return false;
  const window = BrowserWindow.getAllWindows()[0];
  if (!window || window.webContents.isLoading()) {
    pendingPath = path;
    return true;
  }
  window.webContents.send(CHANNELS.fileOpenRequest, path);
  return true;
}

/** 窗口加载完成后补发第一个请求（双击文件启动时常见）。 */
export function flushPendingOpen(): void {
  if (!pendingPath) return;
  const path = pendingPath;
  pendingPath = null;
  requestOpen(path);
}
