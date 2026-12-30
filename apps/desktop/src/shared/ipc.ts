/**
 * 主进程与渲染层之间的唯一契约：通道名 + 请求/响应形状。
 * preload 按这里的类型实现 `window.sqraft`，渲染层只依赖 `SqraftApi`。
 */
import type { GradientValue } from "@sqraft/core";
import type { LanguagePreference, Locale, MessageKey } from "./i18n";
import type { McpClientChannel, McpClientId, McpClientIssueCode } from "./mcp-clients";
import type { CommandId } from "./commands";

/** 磁盘文件的状态（外部改动检测用）：只 stat，不读内容。 */
export interface FileStat {
  path: string;
  exists: boolean;
  mtimeMs: number;
}

export interface OpenedFile {
  path: string;
  name: string;
  mtimeMs: number;
  /** 文件字节数 */
  size: number;
  /**
   * 一次性取件地址（`sqraft-doc://file/<token>`）：渲染层 `fetch` 它流式拿到文件内容。
   * 不经 IPC 整块传字节——上 GB 的文档结构化克隆要好几秒。只能取一次，60 秒内有效。
   */
  url: string;
}

export type OpenFileResult =
  | { status: "canceled" }
  | { status: "ok"; file: OpenedFile }
  | { status: "error"; message: string };

export interface SaveFileRequest {
  path: string;
  bytes: Uint8Array;
  /** 上次读/写时记录的磁盘时间戳；不一致说明文件被外部改过。 */
  expectedMtimeMs: number | null;
  /** 欢迎页「最近打开」的封面（JPEG，约 480×300）；缺省表示这次不更新 */
  thumbnail?: Uint8Array;
}

export type SaveFileResult =
  | { status: "ok"; mtimeMs: number }
  | { status: "conflict"; mtimeMs: number }
  | { status: "error"; message: string };

export interface SaveAsRequest {
  suggestedName: string;
  bytes: Uint8Array;
  /** 见 SaveFileRequest.thumbnail */
  thumbnail?: Uint8Array;
  /** 其它标签已占用的路径：主进程在写盘前比对，冲突就拒绝，避免两份标签指向同一个文件 */
  otherPaths?: string[];
}

export type SaveAsResult =
  | { status: "canceled" }
  /** 目标文件已经开在另一个标签里：这次没有写盘 */
  | { status: "conflict"; path: string; name: string }
  | { status: "ok"; path: string; name: string; mtimeMs: number }
  | { status: "error"; message: string };

/** 欢迎页「最近打开」的一条：文件可能已被移动或删除（mtimeMs = null）。 */
export interface RecentEntry {
  path: string;
  name: string;
  /** 磁盘时间戳；null = 文件不存在 */
  mtimeMs: number | null;
  /** 封面图 data URL；没有缓存（旧文件 / 外部改过）时为 null */
  thumbnail: string | null;
}

export interface RecentThumbnailRequest {
  path: string;
  mtimeMs: number;
  bytes: Uint8Array;
}

/** 多倍率导出的设置（偏好里持久化，也是对话框的默认值）。 */
export interface ExportSettings {
  /** PNG 倍率：1 / 2 / 4 的子集，至少一项 */
  scales: number[];
  /** 是否同时导出 SVG */
  includeSvg: boolean;
  /** 上次保存位置（保存对话框的默认目录） */
  directory?: string;
}

export interface ExportMatrixRequest {
  /** 保存对话框里的默认文件名（不含路径） */
  suggestedName: string;
  /** 已打包好的 zip 字节：条目平铺在根目录 */
  bytes: Uint8Array;
  /** 包内文件数，只用于提示 */
  count: number;
  settings: ExportSettings;
}

/** 字体嵌入（R21）：把 TTF/OTF/WOFF/WOFF2/字体集 face 转成 PPTX 的 EOT（fntdata）。 */
export interface FontToEotInput {
  family: string;
  weight: number;
  italic: boolean;
  /** 直接提供字节（文档内嵌字体 / Geist）；缺省时主进程按族名匹配系统字体 */
  bytes?: Uint8Array;
  faceIndex?: number;
}

export interface FontToEotItem {
  family: string;
  weight: number;
  italic: boolean;
  ok: boolean;
  fntdata?: Uint8Array;
  reason?: string;
}

export interface FontToEotRequest {
  items: FontToEotInput[];
}

export interface FontToEotResult {
  results: FontToEotItem[];
}

export type ExportMatrixResult =
  | { status: "ok"; path: string; name: string; count: number }
  | { status: "canceled" }
  | { status: "error"; message: string };

/** 关闭前询问：保存 / 不保存 / 取消 */
export type UnsavedChoice = "save" | "discard" | "cancel";
/** 外部修改后的保存冲突：覆盖 / 另存为 / 取消 */
export type OverwriteChoice = "overwrite" | "save-as" | "cancel";

/** 主进程菜单要用的会话状态（渲染层推送）。 */
export interface MenuState {
  docOpen: boolean;
  presenting: boolean;
  /** 已登录；未登录时文件与编辑动作全部置灰 */
  signedIn: boolean;
  /** 只读：保存、导出、新建、撤销等编辑动作置灰 */
  readOnly: boolean;
  /** 已停用锁定：登录态仍在但界面是锁定页，所有操作项置灰 */
  locked: boolean;
}

/** 渲染层菜单（Windows 左上角按钮）可执行的动作。 */
export type AppMenuAction =
  | { kind: "command"; id: CommandId }
  | { kind: "openRecent"; path: string }
  | { kind: "minimize" }
  | { kind: "closeWindow" }
  | { kind: "toggleFullscreen" }
  | { kind: "quit" }
  | { kind: "devTools" };

/** 主进程构建、渲染层自绘菜单使用的可序列化菜单项。 */
export interface AppMenuItem {
  label: string;
  hint?: string;
  disabled?: boolean;
  separator?: boolean;
  children?: AppMenuItem[];
  action?: AppMenuAction;
}

/** 账号相位：正常 / 宽限 / 只读 / 锁定。 */
export type AccountPhase = "ok" | "grace" | "readOnly" | "locked";
/** 账号本身的状态（服务端 `account.state`）。 */
export type AccountState = "active" | "disabled";

export interface AccountSeat {
  used: number;
  limit: number;
}

/** 渲染层可见的账号摘要：不含令牌、deviceId、machineKey、requestId。 */
export interface AccountView {
  signedIn: boolean;
  emailMasked: string | null;
  state: AccountState;
  phase: AccountPhase;
  readOnly: boolean;
  seat: AccountSeat | null;
  /** Unix 秒 */
  expiresAt: number | null;
  offlineValidUntil: number | null;
  graceUntil: number | null;
  /** 距只读的天数（向上取整）；只读后为 0 */
  daysLeft: number | null;
  deviceName: string | null;
}

export type LoginPhase = "idle" | "waiting" | "expired" | "offline" | "error" | "deviceFull";

/** 登录门的流程状态；6 位码与 requestId 的值不在这里。 */
export interface LoginView {
  phase: LoginPhase;
  /** 本次 pending 的开始时间（毫秒）；没有 pending 时为 null */
  startedAt: number | null;
  deviceFull: AccountSeat | null;
  /** 最近一次失败的 API code；没有时为 null */
  errorCode: number | null;
  /** 界面用的失败语义；没有失败时为 null */
  errorKind: AccountErrorKind | null;
  /** 2013 时剩余可试次数 */
  attemptsLeft: number | null;
}

export interface AccountSnapshot {
  view: AccountView;
  login: LoginView;
}

export type AccountErrorKind =
  | "generic"
  | "rateLimited"
  | "disabled"
  | "expired"
  | "deviceFull"
  | "unbound"
  | "codeExpired"
  | "codeWrong"
  | "server"
  | "offline"
  | "keychain";

/** 主进程要求渲染层先保存 / 关闭文档，再切换账号状态。 */
export type AccountEndReason = "logout" | "expired" | "unbound" | "disabled";

export interface AccountTransitionRequest {
  id: number;
  reason: AccountEndReason;
}

/** 登录 / 校验 / 登出类操作的结果：失败也带回最新快照，界面不用再取一次。 */
export interface AccountActionResult {
  ok: boolean;
  code: number | null;
  error: AccountErrorKind | null;
  snapshot: AccountSnapshot;
}

/** 内置 Agent 完成时的系统桌面通知载荷（标题/正文由渲染层按当前语言生成） */
export interface AgentNotifyPayload {
  /** 点击通知后要回到的文档标签 id */
  tabId: string;
  title: string;
  body: string;
}

export interface AppInfo {
  name: string;
  version: string;
  dataPath: string;
  language: LanguagePreference;
  locale: Locale;
}

/** 语言偏好的当前解析结果。 */
export interface LanguageState {
  language: LanguagePreference;
  locale: Locale;
}

export interface McpSetupInfo {
  /** 当前端点（服务没起来时是按偏好算出来的地址） */
  url: string;
  /** 实际监听端口；没起来时为 null */
  port: number | null;
  /** 用户显式指定的端口；null = 自动模式（7331 起，被占向上顺延） */
  explicitPort: number | null;
  /** 自动模式下因端口被占而顺延：原来想用的端口；没漂移时为 null */
  driftFrom: number | null;
  listening: boolean;
  /** 启动失败原因（端口被占、权限不足等）；正常时为 null */
  error: string | null;
  /** Claude Code：`claude mcp add --transport http …` */
  commandLine: string;
  /** OpenCode V2 形状（`mcp.servers`，type = remote） */
  opencodeJson: string;
  /** Grok Build（原 Cursor，Agents Window）`mcpServers` 形状（`url`，不需要 `type`） */
  cursorJson: string;
  /** VS Code Copilot 原生形状（`mcpServers` + `type:http`） */
  vscodeJson: string;
  /** Zed `context_servers` 形状 */
  zedJson: string;
  /** Codex `config.toml` 片段 */
  codexToml: string;
  /** Grok Build TUI `~/.grok/config.toml` 片段（`[mcp_servers.sqraft]`） */
  grokToml: string;
}

/** 一条接入问题：message 已本地化，detail/existing 给排障与冲突展示。 */
export interface McpClientIssueInfo {
  code: McpClientIssueCode;
  message: string;
  detail: string | null;
  /** 冲突时用户现有条目的截断 JSON；其它情况为 null */
  existing: string | null;
}

/** 单个客户端的四态快照。 */
export interface McpClientState {
  id: McpClientId;
  detected: boolean;
  state: "connected" | "written" | "absent" | "undetected";
  channel: McpClientChannel | null;
  /** 配置里/清单里记录的地址 */
  url: string | null;
  /** 文件 adapter 的目标路径；CLI 客户端为 null */
  target: string | null;
  /** 本次运行内匹配到的活跃会话数 */
  sessions: number;
  issue: McpClientIssueInfo | null;
  /** 成功写入后的重启提示（i18n key）；无需提示时为 null */
  restartHint: MessageKey | null;
}

export interface McpClientsSyncEvent {
  updated: number;
  failed: number;
}

export interface McpClientsSnapshot {
  listening: boolean;
  /** 当前端点（服务没起来时是按偏好算出来的地址） */
  url: string;
  clients: McpClientState[];
}

export interface McpAttachResult {
  ok: boolean;
  snapshot: McpClientsSnapshot;
  restartHint: MessageKey | null;
  issue: McpClientIssueInfo | null;
}

/** 一条 agent 会话：只读展示用（身份、连接时间、最近一次工具调用）。 */
export interface McpClientInfo {
  id: string;
  /** 身份标签，如 `c1 claude-code/2.1` */
  label: string;
  connectedAt: number;
  lastToolAt?: number;
  lastTool?: string;
}

export interface McpStatus {
  /** 服务是否在监听（端口占用等原因启动失败时为 false） */
  listening: boolean;
  port: number | null;
  url: string | null;
  /** 活跃会话（数量 = 列表长度） */
  clients: McpClientInfo[];
  /** 启动失败原因 */
  error: string | null;
  /** 自动模式下发生漂移时，原来的端口 */
  driftFrom: number | null;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** 主进程抓一张链接图片的结果；失败时 `reason` 直接给用户看。 */
export type FetchImageResult =
  | { ok: true; bytes: Uint8Array; contentType: string; /** 用的是上一次缓存（断网/404/超时） */ stale: boolean }
  | { ok: false; reason: string };

export interface McpCallRequest {
  id: number;
  name: string;
  args: Record<string, unknown>;
  /**
   * 发起这次调用的客户端标签（`c1 claude-code/2.1`）。
   * 只用于界面展示「谁在操作」，不参与命令、不进文档。
   */
  clientLabel?: string;
}

export interface McpCallResult {
  id: number;
  ok: boolean;
  value?: string;
  error?: string;
}

/** 渲染层上报的日志：只收事件文本与字段，主进程统一格式化。 */
export type AppLogLevel = "info" | "warn" | "error";

export interface AppLogEntry {
  level: AppLogLevel;
  event: string;
  fields?: Record<string, unknown>;
}

export interface CloseRequest {
  /** true 表示这次是退出应用，false 只是关闭窗口 */
  quit: boolean;
}

/**
 * 更新器阶段：`dev` / `unsupported` 都不发请求。
 * `available` = 只提示新版本、引导去下载页（Windows，或关闭了自动下载）。
 * `incompatible` = 新版本要求更高的 macOS；当前系统停在可用版本，不下载。
 */
export type UpdatePhase =
  | "dev"
  | "unsupported"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "incompatible"
  | "downloading"
  | "ready"
  | "error";

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  /** 新版本要求的最低 macOS 版本（来自 latest.json 的 minOS）；没有限制为 null */
  minOS: string | null;
  /** 下载进度 0–1；非下载阶段保留上一次值 */
  progress: number;
  /** 面向用户的状态说明（失败原因等）；没有额外信息时为 null */
  message: string | null;
  /** 进入"已就绪"的时间（毫秒）；未就绪为 null */
  readyAt: number | null;
  /** 当前平台是否支持检查更新（Windows 只提示，不自动安装） */
  supported: boolean;
  /** 自动下载开关（设置 → 高级）；关闭后只提示新版本 */
  autoDownload: boolean;
  /** 用户手动关闭过更新横幅的版本：同一版本不再提示，出现更新版本时重新提示 */
  dismissedVersion: string | null;
  /** 手动检查失败且当前走的是自配代理时，界面给一条"检查网络设置"的提示 */
  proxyHint: boolean;
}

/** 网络代理的三种模式：跟随系统 / 直连 / 手动（ADR-0050） */
export type ProxyMode = "system" | "direct" | "manual";

/** 实际生效的来源：设置里的手动代理、环境变量，或系统设置 */
export type ProxySource = "system" | "direct" | "manual" | "env";

/** 出网失败的大类：只用于提示与日志分类，不参与重试决策 */
export type NetworkErrorKind = "proxy" | "auth" | "dns" | "timeout" | "tls" | "other";

export interface NetworkPreferencesView {
  mode: ProxyMode;
  /** 手动模式的代理地址；其它模式为 null */
  url: string | null;
  /** 用户在默认绕过规则之外追加的条目 */
  bypass: string[];
  username: string | null;
  hasPassword: boolean;
  /** 密码存着但解不开（换了机器 / 系统钥匙串不可用）：需要重填 */
  passwordUnreadable: boolean;
}

export interface SystemProxyInfo {
  /** `set` = 有明确代理；`pac` = 脚本；`auto` = 自动检测；`unknown` = 读不到 */
  status: "set" | "none" | "pac" | "auto" | "unknown";
  url: string | null;
  pacUrl: string | null;
}

export interface NetworkEffective {
  source: ProxySource;
  /** 手动 / 环境变量生效时的地址，仅用于展示 */
  display: string | null;
  /** 命中的环境变量名（如 `HTTPS_PROXY`）；没有则为 null */
  envVariable: string | null;
  /** 实际下发给 Chromium 的绕过条目（不含默认项） */
  bypass: string[];
}

export interface NetworkState {
  prefs: NetworkPreferencesView;
  effective: NetworkEffective;
  system: SystemProxyInfo;
}

/** 保存网络设置：`password` 传 null 表示清空，缺省表示不改 */
export interface NetworkSaveInput {
  mode: ProxyMode;
  url?: string | null;
  bypass?: string[];
  username?: string | null;
  password?: string | null;
}

export interface NetworkSaveResult {
  ok: boolean;
  /** 校验失败的原因（已按界面语言翻译）；成功时为 null */
  error: string | null;
  state: NetworkState | null;
}

export interface NetworkTestResult {
  ok: boolean;
  status: number | null;
  ms: number;
  /** 失败原文（含 cause 链），成功时为 null */
  error: string | null;
  kind: NetworkErrorKind | null;
}

/** 内置 Agent 的错误大类：界面按 code 本地化，detail 只放安全的服务端摘要。 */
export type AiErrorCode =
  | "notConfigured"
  | "emptyKey"
  | "safeStorageUnavailable"
  | "unavailable"
  | "auth"
  | "badRequest"
  | "rateLimit"
  | "server"
  | "network"
  | "timeout"
  | "cancelled"
  | "badResponse"
  | "invalidModel"
  | "disabled"
  | "unknown";

export type AiProviderProtocol = "openai" | "anthropic" | "gemini";

/** 模型在渲染层/多供应商状态里的唯一标识；providerId 只能是官方短名或 custom_xxx。 */
export function aiModelKey(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}

/** 合并 `/models` 与 models.dev 后的可用模型描述。 */
export interface AiModelInfo {
  /** 全局唯一的模型标识（providerId::modelId） */
  key: string;
  providerId: string;
  providerName: string;
  id: string;
  name: string;
  /** 元数据明确支持图片输入时才为 true；未知/纯文本按文本视图处理 */
  vision: boolean;
  /** false = 明确不支持；null = 元数据未知（允许选择）；true = 支持 */
  toolCall: boolean | null;
  contextWindow: number;
  maxOutput: number;
}

export interface AiCustomModelConfig {
  id: string;
  name: string;
  vision: boolean;
  toolCall: boolean;
  contextWindow: number;
  maxOutput: number;
}

export interface AiProviderState {
  id: string;
  name: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  official: boolean;
  /** false = 已禁用：保留 Key、配置与缓存，但不进入 Agent 模型列表、不可发起请求 */
  enabled: boolean;
  configured: boolean;
  keyMask: string | null;
  models: AiModelInfo[];
  /** 该供应商上次选择的模型 ID（不含 providerId） */
  selectedModel: string | null;
  /** 官方供应商最近一次拉取模型目录的时间（毫秒）；自定义供应商为 null */
  fetchedAt: number | null;
}

export interface AiState {
  configured: boolean;
  providers: AiProviderState[];
  models: AiModelInfo[];
  /** 全局默认模型 key；新会话默认使用 */
  selectedModel: string | null;
  noticeSeen: boolean;
}

export interface AiActionResult {
  ok: boolean;
  code: AiErrorCode | null;
  status: number | null;
  detail: string | null;
  modelCount: number | null;
  providerId?: string | null;
  state: AiState;
}

export interface AiModelSummary {
  id: string;
  name: string;
}

export interface AiModelsResult {
  ok: boolean;
  code: AiErrorCode | null;
  status: number | null;
  detail: string | null;
  models: AiModelSummary[];
}

export interface AiCustomProviderInput {
  id: string | null;
  name: string;
  baseUrl: string;
  /** 空串/缺省表示沿用已保存的 Key */
  apiKey?: string;
  models: AiCustomModelConfig[];
  /** 保存时尝试调用 `/models` 合并模型列表；失败不阻止保存 */
  autoFetch?: boolean;
}

export interface AiDiscoverModelsInput {
  providerId?: string | null;
  baseUrl?: string;
  apiKey?: string;
}

/** OpenAI-compatible 消息与工具定义：只走主进程到 OpenCode Go，渲染层不直接出网。 */
export interface AiTextPart {
  type: "text";
  text: string;
}

export interface AiImagePart {
  type: "image_url";
  image_url: { url: string };
}

export type AiContent = string | Array<AiTextPart | AiImagePart>;

export interface AiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: AiContent | null;
  tool_calls?: AiToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface AiToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface AiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
}

export interface AiAssistantResult {
  content: string;
  reasoning: string;
  toolCalls: AiToolCall[];
  finishReason: string | null;
  usage: AiUsage | null;
}


export interface AiWorkspaceReadInput {
  root: string;
  path: string;
  startLine?: number;
  endLine?: number;
  /** 完整读取（忽略 2000 / 500 行分段限制，仍受 1MB 文件上限约束）；design.md 上下文使用 */
  full?: boolean;
}

export interface AiWorkspaceReadResult {
  ok: boolean;
  error?: string;
  path?: string;
  content?: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  truncated?: boolean;
  mtimeMs?: number;
  bytes?: number;
}

export interface AiWorkspaceListResult {
  ok: boolean;
  error?: string;
  files: string[];
}

export interface AiWorkspaceWriteResult {
  ok: boolean;
  error?: string;
  path?: string;
  bytes?: number;
  mtimeMs?: number;
}

export interface AiWorkspaceAttachmentFile {
  /** 工作区相对路径，分隔符统一为 `/` */
  path: string;
  kind: import("./ai-files").AiAttachmentEntryKind;
  size: number;
}

export interface AiWorkspaceAttachmentListResult {
  ok: boolean;
  error?: string;
  files: AiWorkspaceAttachmentFile[];
  /** 超过数量上限或扫描预算被截断（仍可能还有未列出的文件） */
  truncated?: boolean;
}

export interface AiWorkspaceAttachmentReadInput {
  root: string;
  path: string;
}

export interface AiWorkspaceAttachmentReadResult {
  ok: boolean;
  error?: string;
  code?: import("./ai-files").AiAttachmentErrorCode;
  kind?: import("./ai-files").AiAttachmentEntryKind;
  /** 规范化后的工作区相对路径 */
  path?: string;
  /** 文本原文或文档提取文本 */
  content?: string;
  pages?: number;
  truncated?: boolean;
  size?: number;
  /** 仅图片：原始字节（主进程限制 20MB） */
  bytes?: Uint8Array;
}

export interface AiExtractAttachmentInput {
  name: string;
  bytes: Uint8Array;
}

export interface AiExtractAttachmentResult {
  ok: boolean;
  error?: string;
  code?: import("./ai-files").AiAttachmentErrorCode;
  kind?: import("./ai-files").AiAttachmentKind;
  content?: string;
  pages?: number;
  truncated?: boolean;
  bytes?: number;
}

export interface AiChatRequest {
  id: string;
  /** 每条会话稳定的路由 ID（OpenCode Go 要求的 x-opencode-session） */
  sessionId: string;
  providerId: string;
  model: string;
  messages: AiChatMessage[];
  tools: AiToolDefinition[];
}

export type AiChatResult =
  | { ok: true; message: AiAssistantResult }
  | { ok: false; code: AiErrorCode; status: number | null; detail: string | null };

export interface AiStreamEvent {
  id: string;
  kind: "text" | "reasoning";
  delta: string;
}

export interface SqraftApi {
  readonly platform: string;
  file: {
    open(): Promise<OpenFileResult>;
    /** 按已知路径打开（最近列表 / 拖拽 / 双击文件 / 第二实例转发），不弹对话框 */
    openPath(path: string): Promise<OpenFileResult>;
    save(request: SaveFileRequest): Promise<SaveFileResult>;
    saveAs(request: SaveAsRequest): Promise<SaveAsResult>;
    /** 导出 PNG / SVG / PPTX：弹系统保存框并落盘（bytes 是原始字节） */
    exportFile(request: { suggestedName: string; bytes: Uint8Array; format: "png" | "svg" | "pptx" }): Promise<SaveAsResult>;
    /** 多倍率导出：选一次目录，把一组文件写进去（同名覆盖） */
    exportMatrix(request: ExportMatrixRequest): Promise<ExportMatrixResult>;
    /** 读取上次的多倍率导出设置（对话框默认值） */
    exportSettings(): Promise<ExportSettings>;
    /** 批量 stat 已保存的文档：外部改动检测只查 mtime，不读内容 */
    stat(paths: string[]): Promise<FileStat[]>;
  };
  font: {
    /** 把候选字体转成 EOT（fntdata）；系统字体来源由主进程按族名解析 */
    toEot(request: FontToEotRequest): Promise<FontToEotResult>;
  };
  dialog: {
    /**
     * 未保存确认框。`names` 给 1 个时问"这个文档"，给多个时问聚合的"保存全部 / 全部不保存"。
     * 返回的 `save` 在聚合语义下表示"保存全部"。
     */
    unsaved(names?: string[]): Promise<UnsavedChoice>;
    overwrite(): Promise<OverwriteChoice>;
    error(message: string): Promise<void>;
  };
  mcp: {
    /** 主进程转发来的一次工具调用（已串行化，一次只有一个在途） */
    onCall(handler: (request: McpCallRequest) => void): () => void;
    respond(result: McpCallResult): void;
    /** 渲染层是工具清单的真源（来自 @sqraft/ai-tools），启动时同步一次 */
    setTools(tools: McpToolInfo[]): void;
    /** 已连接的 agent 客户端与监听状态变化 */
    onStatus(handler: (status: McpStatus) => void): () => void;
    /** 当前状态（渲染层挂载时主动取一次：服务可能比页面先就绪） */
    status(): Promise<McpStatus>;
    /** 接入配置（地址、端口与各客户端片段） */
    setup(): Promise<McpSetupInfo>;
    /** 改端口：null = 自动（7331 起、被占顺延）；数字 = 严格使用，占用即报错 */
    setPort(port: number | null): Promise<McpSetupInfo>;
    /** 六个客户端的四态快照 */
    clients(): Promise<McpClientsSnapshot>;
    /** 一键接入；渲染层只传 id */
    attachClient(id: McpClientId): Promise<McpAttachResult>;
    /** 断开：只删我们那条 entry */
    detachClient(id: McpClientId): Promise<McpAttachResult>;
    /** 显式替换冲突条目（用户确认后调用） */
    replaceClient(id: McpClientId): Promise<McpAttachResult>;
    /** 端口漂移后主进程同步清单内条目；渲染层只用于 toast */
    onClientsSynced(handler: (event: McpClientsSyncEvent) => void): () => void;
  };
  recent: {
    list(): Promise<RecentEntry[]>;
    /** 打开文件后补一张封面（旧版保存的文件没有封面）；失败不影响打开 */
    putThumbnail(request: RecentThumbnailRequest): Promise<void>;
    /** 移除单条最近记录（只删列表记录与封面缓存，不删除磁盘文件） */
    remove(path: string): Promise<void>;
    /** 清空最近列表与封面缓存（文件本身不动） */
    clear(): Promise<void>;
  };
  update: {
    /** 当前状态（渲染层挂载时取一次） */
    state(): Promise<UpdateState>;
    /** 检查更新；`manual` 不受最小检查间隔限制，失败信息会留在状态里 */
    check(manual?: boolean): Promise<UpdateState>;
    /** 重启以安装已就绪的版本：走关闭守卫（未保存时有保存/不保存/取消） */
    restart(): Promise<void>;
    /** 打开发布页下载新版（Windows 没有自动安装，只能走这里）；被系统拦下时返回 false */
    download(): Promise<boolean>;
    /** 自动下载开关：`false` 时只提示新版本（下次检查生效） */
    setAutoDownload(enabled: boolean): Promise<UpdateState>;
    /** 关闭更新横幅：按版本记住，同一版本以后启动不再提示 */
    dismiss(version: string): Promise<UpdateState>;
    /** 主进程推送的状态变化 */
    onState(handler: (state: UpdateState) => void): () => void;
  };
  network: {
    /** 当前设置、生效来源与（只读）系统代理；打开设置页时取一次 */
    state(): Promise<NetworkState>;
    set(input: NetworkSaveInput): Promise<NetworkSaveResult>;
    /** 用当前配置请求一次更新清单，验证代理是否真的通 */
    test(): Promise<NetworkTestResult>;
  };
  ai: {
    /** 当前配置视图（不含 Key 明文） */
    state(): Promise<AiState>;
    /** 校验并保存官方供应商 Key；校验失败不覆盖旧 Key */
    saveKey(providerId: string, apiKey: string): Promise<AiActionResult>;
    /** 测试连接；传入空串时测试已保存的 Key，不保存新值 */
    test(providerId: string, apiKey?: string): Promise<AiActionResult>;
    /** 清除指定供应商的 Key、模型列表并停止该供应商运行中的请求；保留自定义供应商配置 */
    clearKey(providerId: string): Promise<AiActionResult>;
    /** 把已保存的供应商 Key 解密后直接写入系统剪贴板（明文不返回渲染层） */
    copyKey(providerId: string): Promise<AiActionResult>;
    /** 启用 / 禁用指定供应商（禁用保留全部配置与缓存，只是不参与 Agent 模型列表） */
    setProviderEnabled(providerId: string, enabled: boolean): Promise<AiActionResult>;
    /** 保存或新建自定义供应商（名称、Base URL、可选 Key、模型与能力） */
    saveCustom(input: AiCustomProviderInput): Promise<AiActionResult>;
    /** 删除自定义供应商及其 Key、模型缓存 */
    deleteProvider(providerId: string): Promise<AiActionResult>;
    /** 调取供应商的 `/models`（测试连接或自定义供应商自动获取模型） */
    fetchModels(input: AiDiscoverModelsInput): Promise<AiModelsResult>;
    /** 读取当前工作区（文档所在目录）内文本文件；支持行范围 */
    readWorkspaceFile(input: AiWorkspaceReadInput): Promise<AiWorkspaceReadResult>;
    /** 列出当前工作区内的文本文件（忽略隐藏目录与 node_modules） */
    listWorkspaceFiles(root: string): Promise<AiWorkspaceListResult>;
    /** 列出当前工作区内可被 @ 引用的附件文件（图片 / 文本 / PDF / DOCX / PPTX；6 层 / 500 个上限） */
    listWorkspaceAttachments(root: string): Promise<AiWorkspaceAttachmentListResult>;
    /** 读取一个工作区附件：文本返回原文，文档在主进程解析为文本，图片返回原始字节 */
    readWorkspaceAttachment(input: AiWorkspaceAttachmentReadInput): Promise<AiWorkspaceAttachmentReadResult>;
    /** 仅允许写工作区根目录下的 design.md（原子写） */
    writeDesignSpec(root: string, content: string): Promise<AiWorkspaceWriteResult>;
    /** 解析附件二进制（PDF / DOCX / PPTX）为文本，只在内存中处理 */
    extractAttachment(input: AiExtractAttachmentInput): Promise<AiExtractAttachmentResult>;
    /** 记住当前模型选择（全局模型 key） */
    setModel(model: string): Promise<AiState>;
    /** 记住首次出网提示已读 */
    dismissNotice(): Promise<AiState>;
    /** 开始一次模型请求；增量通过 onStream 推送，Promise 在完成/失败时收口 */
    chat(request: AiChatRequest): Promise<AiChatResult>;
    /** 中止一次运行中的模型请求 */
    abort(id: string): void;
    /** 主进程推送的流式增量 */
    onStream(handler: (event: AiStreamEvent) => void): () => void;
    /** 后台刷新模型目录等状态变化 */
    onStateChanged(handler: (state: AiState) => void): () => void;
  };
  account: {
    /** 当前账号与登录门快照（渲染层挂载时取一次） */
    state(): Promise<AccountSnapshot>;
    /** 账号或登录状态变化时由主进程推送 */
    onChanged(handler: (snapshot: AccountSnapshot) => void): () => void;
    /** 生成 requestId 并打开官网登录页 */
    beginLogin(): Promise<AccountActionResult>;
    /** 用同一个 requestId 重新打开浏览器 */
    reopenBrowser(): Promise<AccountActionResult>;
    /** 提交网页上的 6 位返回码 */
    submitCode(code: string): Promise<AccountActionResult>;
    /** 取消本次登录，清 pending */
    cancelLogin(): Promise<AccountSnapshot>;
    /** 设备已满 / 只读 / 锁定时的「重新检查」 */
    retry(): Promise<AccountActionResult>;
    /** 退出登录（会先走未保存检查） */
    logout(): Promise<AccountActionResult>;
    /** 打开官网账号中心 */
    openCenter(): Promise<void>;
    /** 打开官网设备管理 */
    openDevices(): Promise<void>;
    /** 打开隐私政策（开发环境是本机官网，打包版是 sqraft.design） */
    openPrivacy(): Promise<void>;
    /** 主进程要求先保存 / 关闭文档（退出、过期、解绑、停用） */
    onTransition(handler: (request: AccountTransitionRequest) => void): () => void;
    /** 渲染层处理完转场后回执；`ok = false` 表示用户取消 */
    finishTransition(id: number, ok: boolean): void;
  };
  menu: {
    /** 菜单点击 → 与快捷键相同的动作 id */
    onCommand(handler: (action: string) => void): () => void;
    /** 把当前键位同步给主进程，用于菜单里的快捷键提示 */
    setBindings(bindings: Record<string, string>): void;
    /** 文档是否打开、是否在演示：主进程据此置灰菜单项 */
    setState(state: MenuState): void;
    /** 取当前完整菜单模型（Windows 左上角自绘菜单用；每次打开都取最新状态） */
    model(): Promise<AppMenuItem[]>;
    /** 执行菜单动作 */
    invoke(action: AppMenuAction): Promise<void>;
  };
  prefs: {
    /** 用户保存的渐变预设（上限由主进程夹取；不存名字，只存渐变值） */
    gradientPresets(): Promise<GradientValue[]>;
    /** 覆写用户预设，返回夹取后的结果（超出上限的部分被丢弃） */
    setGradientPresets(presets: GradientValue[]): Promise<GradientValue[]>;
    /** Agent 光标（MCP 调用时的画布动画）开关；缺省开启 */
    agentCursor(): Promise<boolean>;
    /** 切换 Agent 光标开关，返回落盘后的值 */
    setAgentCursor(enabled: boolean): Promise<boolean>;
  };
  app: {
    info(): Promise<AppInfo>;
    /** 执行主进程专属命令（设置 / MCP 面板 / 清缓存 / 日志目录 / 关于 / 检查更新） */
    runCommand(id: CommandId): Promise<boolean>;
    /** 改界面语言（auto / zh-CN / en-US / ja-JP / ko-KR），主进程持久化并广播解析结果 */
    setLanguage(preference: LanguagePreference): Promise<LanguageState>;
    /** 语言切换后的广播（已解析的 locale） */
    onLanguageChange(handler: (locale: Locale) => void): () => void;
    /** 在访达中显示随包分发的许可文本（Electron / Chromium / 第三方） */
    showLicenses(): Promise<void>;
    /** 写系统剪贴板（渲染层不需要剪贴板权限） */
    copyText(text: string): void;
    /** 显示系统桌面通知（内置 Agent 完成且窗口未聚焦时）；返回是否成功显示 */
    notifyAgent(payload: AgentNotifyPayload): Promise<boolean>;
    /** 用户点击 Agent 系统通知：主进程要求切到对应标签并展开 Agent 面板 */
    onAgentNotificationClick(handler: (tabId: string) => void): () => void;
    /**
     * 读剪贴板里的图片字节（没有图返回 null）；渲染层拿不到剪贴板权限。
     * 不返回 mime：真实格式由渲染层按 magic bytes 判定（扩展名/声明都不可信）。
     */
    readClipboardImage(): Promise<Uint8Array | null>;
    /**
     * 抓一张链接（远程）图片：主进程负责校验地址、限大小/超时、读写本地缓存。
     * 渲染层拿不到网络（CSP `connect-src 'self'`），只能经这里。
     * `force` = 用户点了「重新抓取」：跳过本会话的缓存直读，重新请求一次。
     */
    fetchImage(url: string, options?: { force?: boolean }): Promise<FetchImageResult>;
    /** 清空链接图片的本地缓存；返回释放的字节数 */
    clearImageCache(): Promise<{ bytes: number }>;
    /** 把 PNG data URL 写进系统剪贴板（复制为图片） */
    writeClipboardImage(dataUrl: string): Promise<boolean>;
    /** 把节点载荷写进系统剪贴板的 sqraft 自定义 MIME（JSON 字符串） */
    writeClipboardNodes(json: string): Promise<void>;
    /** 读节点载荷；剪贴板里没有 sqraft 数据时返回 null */
    readClipboardNodes(): Promise<string | null>;
    /** 读剪贴板纯文本（输入框里的粘贴用它，因为 ⌘V 的菜单 role 会让位） */
    readClipboardText(): Promise<string>;
    /** 渲染层装好监听后通知主进程：可以补发积压的打开请求了 */
    signalReady(): void;
    /** 主进程请求打开某个文件（recent / 拖拽 / 文件关联 / 第二实例） */
    onOpenRequest(handler: (path: string) => void): () => void;
    /** 让主进程显示"已修改"标记并记住脏状态（anyDirty 拦退出，active* 只影响标题） */
    setDirty(state: { anyDirty: boolean; activeName: string; activeDirty: boolean }): void;
    /** 渲染层日志：主进程统一格式化，写终端与平台日志目录（`app.getPath("logs")`） */
    log(level: AppLogLevel, event: string, fields?: Record<string, unknown>): void;
    /** 主进程请求关闭；渲染层处理完保存后调用 finishClose */
    onCloseRequest(handler: (request: CloseRequest) => void): () => void;
    finishClose(quit: boolean): void;
    /** 用户在"保存 / 不保存 / 取消"里选了取消：解除挂起的关闭请求 */
    cancelClose(): void;
    /** 请求关闭当前窗口（Home 上按 ⌘W）：仍走 CloseGuard 的未保存检查 */
    closeWindow(): void;
    /** 在系统文件管理器里定位一个文件（标签右键）；文件不存在时忽略 */
    revealPath(path: string): Promise<void>;
  };
}

export const CHANNELS = {
  fileOpen: "file:open",
  fileSave: "file:save",
  fileSaveAs: "file:save-as",
  fileExport: "file:export",
  fileExportMatrix: "file:export-matrix",
  fileExportSettings: "file:export-settings",
  fontToEot: "font:to-eot",
  prefsGradientPresets: "prefs:gradient-presets",
  prefsSetGradientPresets: "prefs:set-gradient-presets",
  prefsAgentCursor: "prefs:agent-cursor",
  prefsSetAgentCursor: "prefs:set-agent-cursor",
  fileOpenPath: "file:open-path",
  fileStat: "file:stat",
  fileOpenRequest: "file:open-request",
  fileDropped: "file:dropped",
  dialogUnsaved: "dialog:unsaved",
  dialogOverwrite: "dialog:overwrite",
  dialogError: "dialog:error",
  mcpCall: "mcp:call",
  mcpRespond: "mcp:respond",
  mcpSetTools: "mcp:set-tools",
  mcpStatus: "mcp:status",
  mcpStatusQuery: "mcp:status:query",
  mcpSetup: "mcp:setup",
  mcpSetPort: "mcp:set-port",
  mcpClients: "mcp:clients",
  mcpClientsAttach: "mcp:clients:attach",
  mcpClientsDetach: "mcp:clients:detach",
  mcpClientsReplace: "mcp:clients:replace",
  mcpClientsSynced: "mcp:clients:synced",
  appCopyText: "app:copy-text",
  appAgentNotify: "app:agent-notify",
  appAgentNotifyClick: "app:agent-notify-click",
  appRunCommand: "app:run-command",
  appFetchImage: "app:fetch-image",
  appClearImageCache: "app:clear-image-cache",
  appClipboardImage: "app:clipboard-image",
  appClipboardText: "app:clipboard-text",
  appClipboardImageWrite: "app:clipboard-image-write",
  appClipboardNodesWrite: "app:clipboard-nodes-write",
  appClipboardNodesRead: "app:clipboard-nodes-read",
  appInfo: "app:info",
  appSetLanguage: "app:set-language",
  appLanguageChanged: "app:language-changed",
  /** 在访达里打开许可文本目录（关于面板的「开源许可」） */
  appShowLicenses: "app:show-licenses",
  recentList: "recent:list",
  recentThumbnail: "recent:thumbnail",
  recentRemove: "recent:remove",
  recentClear: "recent:clear",
  updateState: "update:state",
  updateCheck: "update:check",
  updateRestart: "update:restart",
  updateDownload: "update:download",
  updateSetAutoDownload: "update:set-auto-download",
  updateDismiss: "update:dismiss",
  updateChanged: "update:changed",
  networkState: "network:state",
  networkSet: "network:set",
  networkTest: "network:test",
  aiState: "ai:state",
  aiSaveKey: "ai:save-key",
  aiTest: "ai:test",
  aiClearKey: "ai:clear-key",
  aiCopyKey: "ai:copy-key",
  aiSaveCustom: "ai:save-custom",
  aiDeleteProvider: "ai:delete-provider",
  aiFetchModels: "ai:fetch-models",
  aiReadWorkspaceFile: "ai:read-workspace-file",
  aiListWorkspaceFiles: "ai:list-workspace-files",
  aiListWorkspaceAttachments: "ai:list-workspace-attachments",
  aiReadWorkspaceAttachment: "ai:read-workspace-attachment",
  aiWriteDesignSpec: "ai:write-design-spec",
  aiExtractAttachment: "ai:extract-attachment",
  aiSetProviderEnabled: "ai:set-provider-enabled",
  aiSetModel: "ai:set-model",
  aiDismissNotice: "ai:dismiss-notice",
  aiChat: "ai:chat",
  aiAbort: "ai:abort",
  aiStream: "ai:stream",
  aiStateChanged: "ai:state-changed",
  accountState: "account:state",
  accountChanged: "account:changed",
  accountLoginBegin: "account:login-begin",
  accountLoginReopen: "account:login-reopen",
  accountLoginCode: "account:login-code",
  accountLoginCancel: "account:login-cancel",
  accountRetry: "account:retry",
  accountLogout: "account:logout",
  accountOpenCenter: "account:open-center",
  accountOpenDevices: "account:open-devices",
  accountOpenPrivacy: "account:open-privacy",
  accountTransition: "account:transition",
  accountTransitionResult: "account:transition-result",
  menuCommand: "menu:command",
  menuSetBindings: "menu:set-bindings",
  menuSetState: "menu:set-state",
  menuModel: "menu:model",
  menuInvoke: "menu:invoke",
  appRendererReady: "app:renderer-ready",
  appSetDirty: "app:set-dirty",
  appLog: "app:log",
  appRequestClose: "app:request-close",
  appFinishClose: "app:finish-close",
  appCancelClose: "app:cancel-close",
  appCloseWindow: "app:close-window",
  appRevealPath: "app:reveal-path",
} as const;
