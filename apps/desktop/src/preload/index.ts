import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  CHANNELS,
  type AgentNotifyPayload,
  type AppInfo,
  type AppLogLevel,
  type AppMenuAction,
  type AppMenuItem,
  type CloseRequest,
  type ExportMatrixRequest,
  type ExportMatrixResult,
  type ExportSettings,
  type FetchImageResult,
  type FileStat,
  type FontToEotRequest,
  type FontToEotResult,
  type LanguageState,
  type McpCallRequest,
  type MenuState,
  type McpCallResult,
  type McpClientsSnapshot,
  type McpClientsSyncEvent,
  type McpAttachResult,
  type McpSetupInfo,
  type McpStatus,
  type McpToolInfo,
  type NetworkSaveInput,
  type NetworkSaveResult,
  type NetworkState,
  type NetworkTestResult,
  type AccountActionResult,
  type AccountSnapshot,
  type AccountTransitionRequest,
  type AiActionResult,
  type AiChatRequest,
  type AiChatResult,
  type AiCustomProviderInput,
  type AiDiscoverModelsInput,
  type AiExtractAttachmentInput,
  type AiExtractAttachmentResult,
  type AiModelsResult,
  type AiState,
  type AiWorkspaceAttachmentListResult,
  type AiWorkspaceAttachmentReadInput,
  type AiWorkspaceAttachmentReadResult,
  type AiWorkspaceListResult,
  type AiWorkspaceReadInput,
  type AiWorkspaceReadResult,
  type AiWorkspaceWriteResult,
  type AiStreamEvent,
  type OpenFileResult,
  type OverwriteChoice,
  type RecentEntry,
  type RecentThumbnailRequest,
  type SaveAsRequest,
  type SaveAsResult,
  type SaveFileRequest,
  type SaveFileResult,
  type SqraftApi,
  type UnsavedChoice,
  type UpdateState,
} from "../shared/ipc";
import type { LanguagePreference, Locale } from "../shared/i18n";
import type { GradientValue } from "@sqraft/core";
import type { McpClientId } from "../shared/mcp-clients";
import type { CommandId } from "../shared/commands";

/**
 * 渲染层能接触到的全部主进程能力，只有这一处。
 * 全部通道在 shared/ipc 里显式声明；不暴露 ipcRenderer 本身。
 */
const api: SqraftApi = {
  platform: process.platform,
  file: {
    open: () => ipcRenderer.invoke(CHANNELS.fileOpen) as Promise<OpenFileResult>,
    openPath: (path: string) => ipcRenderer.invoke(CHANNELS.fileOpenPath, path) as Promise<OpenFileResult>,
    stat: (paths: string[]) => ipcRenderer.invoke(CHANNELS.fileStat, paths) as Promise<FileStat[]>,
    save: (request: SaveFileRequest) => ipcRenderer.invoke(CHANNELS.fileSave, request) as Promise<SaveFileResult>,
    saveAs: (request: SaveAsRequest) => ipcRenderer.invoke(CHANNELS.fileSaveAs, request) as Promise<SaveAsResult>,
    exportFile: (request: { suggestedName: string; bytes: Uint8Array; format: "png" | "svg" | "pptx" }) =>
      ipcRenderer.invoke(CHANNELS.fileExport, request) as Promise<SaveAsResult>,
    exportMatrix: (request: ExportMatrixRequest) =>
      ipcRenderer.invoke(CHANNELS.fileExportMatrix, request) as Promise<ExportMatrixResult>,
    exportSettings: () => ipcRenderer.invoke(CHANNELS.fileExportSettings) as Promise<ExportSettings>,
  },
  prefs: {
    gradientPresets: () => ipcRenderer.invoke(CHANNELS.prefsGradientPresets) as Promise<GradientValue[]>,
    setGradientPresets: (presets: GradientValue[]) =>
      ipcRenderer.invoke(CHANNELS.prefsSetGradientPresets, presets) as Promise<GradientValue[]>,
    agentCursor: () => ipcRenderer.invoke(CHANNELS.prefsAgentCursor) as Promise<boolean>,
    setAgentCursor: (enabled: boolean) =>
      ipcRenderer.invoke(CHANNELS.prefsSetAgentCursor, enabled === true) as Promise<boolean>,
  },
  font: {
    toEot: (request: FontToEotRequest) =>
      ipcRenderer.invoke(CHANNELS.fontToEot, request) as Promise<FontToEotResult>,
  },
  dialog: {
    unsaved: (names?: string[]) => ipcRenderer.invoke(CHANNELS.dialogUnsaved, names) as Promise<UnsavedChoice>,
    overwrite: () => ipcRenderer.invoke(CHANNELS.dialogOverwrite) as Promise<OverwriteChoice>,
    error: (message: string) => ipcRenderer.invoke(CHANNELS.dialogError, message) as Promise<void>,
  },
  mcp: {
    onCall: (handler: (request: McpCallRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: McpCallRequest) => handler(request);
      ipcRenderer.on(CHANNELS.mcpCall, listener);
      return () => ipcRenderer.removeListener(CHANNELS.mcpCall, listener);
    },
    respond: (result: McpCallResult) => ipcRenderer.send(CHANNELS.mcpRespond, result),
    setTools: (tools: McpToolInfo[]) => ipcRenderer.send(CHANNELS.mcpSetTools, tools),
    setup: () => ipcRenderer.invoke(CHANNELS.mcpSetup) as Promise<McpSetupInfo>,
    setPort: (port: number | null) => ipcRenderer.invoke(CHANNELS.mcpSetPort, port) as Promise<McpSetupInfo>,
    clients: () => ipcRenderer.invoke(CHANNELS.mcpClients) as Promise<McpClientsSnapshot>,
    attachClient: (id: McpClientId) => ipcRenderer.invoke(CHANNELS.mcpClientsAttach, id) as Promise<McpAttachResult>,
    detachClient: (id: McpClientId) => ipcRenderer.invoke(CHANNELS.mcpClientsDetach, id) as Promise<McpAttachResult>,
    replaceClient: (id: McpClientId) => ipcRenderer.invoke(CHANNELS.mcpClientsReplace, id) as Promise<McpAttachResult>,
    onClientsSynced: (handler: (event: McpClientsSyncEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, next: McpClientsSyncEvent) => handler(next);
      ipcRenderer.on(CHANNELS.mcpClientsSynced, listener);
      return () => ipcRenderer.removeListener(CHANNELS.mcpClientsSynced, listener);
    },
    onStatus: (handler: (status: McpStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: McpStatus) => handler(status);
      ipcRenderer.on(CHANNELS.mcpStatus, listener);
      return () => ipcRenderer.removeListener(CHANNELS.mcpStatus, listener);
    },
    status: () => ipcRenderer.invoke(CHANNELS.mcpStatusQuery) as Promise<McpStatus>,
  },
  recent: {
    list: () => ipcRenderer.invoke(CHANNELS.recentList) as Promise<RecentEntry[]>,
    putThumbnail: (request: RecentThumbnailRequest) =>
      ipcRenderer.invoke(CHANNELS.recentThumbnail, request) as Promise<void>,
    remove: (path: string) =>
      ipcRenderer.invoke(CHANNELS.recentRemove, path) as Promise<void>,
    clear: () => ipcRenderer.invoke(CHANNELS.recentClear) as Promise<void>,
  },
  update: {
    state: () => ipcRenderer.invoke(CHANNELS.updateState) as Promise<UpdateState>,
    check: (manual?: boolean) => ipcRenderer.invoke(CHANNELS.updateCheck, manual === true) as Promise<UpdateState>,
    restart: () => ipcRenderer.invoke(CHANNELS.updateRestart) as Promise<void>,
    download: () => ipcRenderer.invoke(CHANNELS.updateDownload) as Promise<boolean>,
    setAutoDownload: (enabled: boolean) =>
      ipcRenderer.invoke(CHANNELS.updateSetAutoDownload, enabled === true) as Promise<UpdateState>,
    dismiss: (version: string) => ipcRenderer.invoke(CHANNELS.updateDismiss, version) as Promise<UpdateState>,
    onState: (handler: (state: UpdateState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, next: UpdateState) => handler(next);
      ipcRenderer.on(CHANNELS.updateChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.updateChanged, listener);
    },
  },
  network: {
    state: () => ipcRenderer.invoke(CHANNELS.networkState) as Promise<NetworkState>,
    set: (input: NetworkSaveInput) => ipcRenderer.invoke(CHANNELS.networkSet, input) as Promise<NetworkSaveResult>,
    test: () => ipcRenderer.invoke(CHANNELS.networkTest) as Promise<NetworkTestResult>,
  },
  ai: {
    state: () => ipcRenderer.invoke(CHANNELS.aiState) as Promise<AiState>,
    saveKey: (providerId: string, apiKey: string) =>
      ipcRenderer.invoke(CHANNELS.aiSaveKey, providerId, apiKey) as Promise<AiActionResult>,
    test: (providerId: string, apiKey?: string) =>
      ipcRenderer.invoke(CHANNELS.aiTest, providerId, apiKey) as Promise<AiActionResult>,
    clearKey: (providerId: string) =>
      ipcRenderer.invoke(CHANNELS.aiClearKey, providerId) as Promise<AiActionResult>,
    copyKey: (providerId: string) =>
      ipcRenderer.invoke(CHANNELS.aiCopyKey, providerId) as Promise<AiActionResult>,
    setProviderEnabled: (providerId: string, enabled: boolean) =>
      ipcRenderer.invoke(CHANNELS.aiSetProviderEnabled, providerId, enabled) as Promise<AiActionResult>,
    saveCustom: (input: AiCustomProviderInput) =>
      ipcRenderer.invoke(CHANNELS.aiSaveCustom, input) as Promise<AiActionResult>,
    deleteProvider: (providerId: string) =>
      ipcRenderer.invoke(CHANNELS.aiDeleteProvider, providerId) as Promise<AiActionResult>,
    fetchModels: (input: AiDiscoverModelsInput) =>
      ipcRenderer.invoke(CHANNELS.aiFetchModels, input) as Promise<AiModelsResult>,
    readWorkspaceFile: (input: AiWorkspaceReadInput) =>
      ipcRenderer.invoke(CHANNELS.aiReadWorkspaceFile, input) as Promise<AiWorkspaceReadResult>,
    listWorkspaceFiles: (root: string) =>
      ipcRenderer.invoke(CHANNELS.aiListWorkspaceFiles, root) as Promise<AiWorkspaceListResult>,
    listWorkspaceAttachments: (root: string) =>
      ipcRenderer.invoke(CHANNELS.aiListWorkspaceAttachments, root) as Promise<AiWorkspaceAttachmentListResult>,
    readWorkspaceAttachment: (input: AiWorkspaceAttachmentReadInput) =>
      ipcRenderer.invoke(CHANNELS.aiReadWorkspaceAttachment, input) as Promise<AiWorkspaceAttachmentReadResult>,
    writeDesignSpec: (root: string, content: string) =>
      ipcRenderer.invoke(CHANNELS.aiWriteDesignSpec, root, content) as Promise<AiWorkspaceWriteResult>,
    extractAttachment: (input: AiExtractAttachmentInput) =>
      ipcRenderer.invoke(CHANNELS.aiExtractAttachment, input) as Promise<AiExtractAttachmentResult>,
    setModel: (model: string) => ipcRenderer.invoke(CHANNELS.aiSetModel, model) as Promise<AiState>,
    dismissNotice: () => ipcRenderer.invoke(CHANNELS.aiDismissNotice) as Promise<AiState>,
    chat: (request: AiChatRequest) => ipcRenderer.invoke(CHANNELS.aiChat, request) as Promise<AiChatResult>,
    abort: (id: string) => ipcRenderer.send(CHANNELS.aiAbort, id),
    onStream: (handler: (event: AiStreamEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, next: AiStreamEvent) => handler(next);
      ipcRenderer.on(CHANNELS.aiStream, listener);
      return () => ipcRenderer.removeListener(CHANNELS.aiStream, listener);
    },
    onStateChanged: (handler: (state: AiState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, next: AiState) => handler(next);
      ipcRenderer.on(CHANNELS.aiStateChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.aiStateChanged, listener);
    },
  },
  account: {
    state: () => ipcRenderer.invoke(CHANNELS.accountState) as Promise<AccountSnapshot>,
    onChanged: (handler: (snapshot: AccountSnapshot) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: AccountSnapshot) => handler(snapshot);
      ipcRenderer.on(CHANNELS.accountChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.accountChanged, listener);
    },
    beginLogin: () => ipcRenderer.invoke(CHANNELS.accountLoginBegin) as Promise<AccountActionResult>,
    reopenBrowser: () => ipcRenderer.invoke(CHANNELS.accountLoginReopen) as Promise<AccountActionResult>,
    submitCode: (code: string) =>
      ipcRenderer.invoke(CHANNELS.accountLoginCode, code) as Promise<AccountActionResult>,
    cancelLogin: () => ipcRenderer.invoke(CHANNELS.accountLoginCancel) as Promise<AccountSnapshot>,
    retry: () => ipcRenderer.invoke(CHANNELS.accountRetry) as Promise<AccountActionResult>,
    logout: () => ipcRenderer.invoke(CHANNELS.accountLogout) as Promise<AccountActionResult>,
    openCenter: () => ipcRenderer.invoke(CHANNELS.accountOpenCenter) as Promise<void>,
    openDevices: () => ipcRenderer.invoke(CHANNELS.accountOpenDevices) as Promise<void>,
    openPrivacy: () => ipcRenderer.invoke(CHANNELS.accountOpenPrivacy) as Promise<void>,
    onTransition: (handler: (request: AccountTransitionRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: AccountTransitionRequest) => handler(request);
      ipcRenderer.on(CHANNELS.accountTransition, listener);
      return () => ipcRenderer.removeListener(CHANNELS.accountTransition, listener);
    },
    finishTransition: (id: number, ok: boolean) =>
      ipcRenderer.send(CHANNELS.accountTransitionResult, { id, ok }),
  },
  menu: {
    onCommand: (handler: (action: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, action: string) => handler(action);
      ipcRenderer.on(CHANNELS.menuCommand, listener);
      return () => ipcRenderer.removeListener(CHANNELS.menuCommand, listener);
    },
    setBindings: (bindings: Record<string, string>) => ipcRenderer.send(CHANNELS.menuSetBindings, bindings),
    setState: (state: MenuState) => ipcRenderer.send(CHANNELS.menuSetState, state),
    model: () => ipcRenderer.invoke(CHANNELS.menuModel) as Promise<AppMenuItem[]>,
    invoke: (action: AppMenuAction) => ipcRenderer.invoke(CHANNELS.menuInvoke, action) as Promise<void>,
  },
  app: {
    info: () => ipcRenderer.invoke(CHANNELS.appInfo) as Promise<AppInfo>,
    runCommand: (id: CommandId) => ipcRenderer.invoke(CHANNELS.appRunCommand, id) as Promise<boolean>,
    setLanguage: (preference: LanguagePreference) =>
      ipcRenderer.invoke(CHANNELS.appSetLanguage, preference) as Promise<LanguageState>,
    onLanguageChange: (handler: (locale: Locale) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, locale: Locale) => handler(locale);
      ipcRenderer.on(CHANNELS.appLanguageChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.appLanguageChanged, listener);
    },
    showLicenses: () => ipcRenderer.invoke(CHANNELS.appShowLicenses) as Promise<void>,
    copyText: (text: string) => ipcRenderer.send(CHANNELS.appCopyText, text),
    notifyAgent: (payload: AgentNotifyPayload) =>
      ipcRenderer.invoke(CHANNELS.appAgentNotify, payload) as Promise<boolean>,
    onAgentNotificationClick: (handler: (tabId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string) => handler(tabId);
      ipcRenderer.on(CHANNELS.appAgentNotifyClick, listener);
      return () => ipcRenderer.removeListener(CHANNELS.appAgentNotifyClick, listener);
    },
    readClipboardImage: () => ipcRenderer.invoke(CHANNELS.appClipboardImage) as Promise<Uint8Array | null>,
    fetchImage: (url: string, options?: { force?: boolean }) =>
      ipcRenderer.invoke(CHANNELS.appFetchImage, url, options) as Promise<FetchImageResult>,
    clearImageCache: () => ipcRenderer.invoke(CHANNELS.appClearImageCache) as Promise<{ bytes: number }>,
    writeClipboardImage: (dataUrl: string) =>
      ipcRenderer.invoke(CHANNELS.appClipboardImageWrite, dataUrl) as Promise<boolean>,
    writeClipboardNodes: (json: string) =>
      ipcRenderer.invoke(CHANNELS.appClipboardNodesWrite, json) as Promise<void>,
    readClipboardNodes: () => ipcRenderer.invoke(CHANNELS.appClipboardNodesRead) as Promise<string | null>,
    readClipboardText: () => ipcRenderer.invoke(CHANNELS.appClipboardText) as Promise<string>,
    signalReady: () => ipcRenderer.send(CHANNELS.appRendererReady),
    onOpenRequest: (handler: (path: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, path: string) => handler(path);
      ipcRenderer.on(CHANNELS.fileOpenRequest, listener);
      return () => ipcRenderer.removeListener(CHANNELS.fileOpenRequest, listener);
    },
    setDirty: (state: { anyDirty: boolean; activeName: string; activeDirty: boolean }) =>
      ipcRenderer.send(CHANNELS.appSetDirty, state),
    log: (level: AppLogLevel, event: string, fields?: Record<string, unknown>) =>
      ipcRenderer.send(CHANNELS.appLog, { level, event, fields }),
    onCloseRequest: (handler: (request: CloseRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: CloseRequest) => handler(request);
      ipcRenderer.on(CHANNELS.appRequestClose, listener);
      return () => ipcRenderer.removeListener(CHANNELS.appRequestClose, listener);
    },
    finishClose: (quit: boolean) => ipcRenderer.send(CHANNELS.appFinishClose, { quit }),
    cancelClose: () => ipcRenderer.send(CHANNELS.appCancelClose),
    closeWindow: () => ipcRenderer.send(CHANNELS.appCloseWindow),
    revealPath: (path: string) => ipcRenderer.invoke(CHANNELS.appRevealPath, path) as Promise<void>,
  },
};

contextBridge.exposeInMainWorld("sqraft", api);

/**
 * 拖拽打开：File 对象只在 preload 侧解析成本地路径（webUtils），
 * 不把 File 跨 contextBridge 传，也不让渲染层接触文件系统。
 */
window.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  document.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    const path = webUtils.getPathForFile(file);
    // 只有 .sqraft 交给主进程打开；图片等其它文件留给渲染层自己处理
    if (path && path.toLowerCase().endsWith(".sqraft")) ipcRenderer.send(CHANNELS.fileDropped, path);
  });
});
