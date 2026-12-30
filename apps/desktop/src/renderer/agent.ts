/**
 * 内置 Agent 的渲染层状态与执行循环：
 * - 每个文档标签一条内存会话（聊天记录、草稿、附件、当前模型）；
 * - 循环调用主进程模型客户端，工具执行复用 mcp-host 的执行器与单飞锁；
 * - 上下文按 70% 窗口压缩早期工具结果；一次工具调用一个撤销步由 ai-tools 保证。
 */
import { reactive, watch } from "vue";
import { toOpenAITools } from "@sqraft/ai-tools";
import type {
  AiChatMessage,
  AiContent,
  AiErrorCode,
  AiModelInfo,
  AiState,
  AiToolCall,
  AiToolDefinition,
} from "../shared/ipc";
import { activeSession, docTabs, findTab, type TabSession } from "./sessions";
import { panelsUi, setAgentPanelOpen } from "./focus";
import {
  clearAgentUnread,
  markAgentUnread,
  shouldNotifyCompletion,
  summarizeAssistantReply,
  type AgentCompletionKind,
} from "./agent-notify";
import { showToast } from "./toast";
import { t } from "./i18n";
import type { MessageKey } from "../shared/i18n";
import { runBuiltInAgentTool } from "./mcp-host";
import { tabLabel } from "./tab-label";
import { MAX_AGENT_IMAGES } from "./agent-images";
import { clearAgentClipboardSnapshotForSession } from "./agent-editor-clipboard";
import type { MentionSpan } from "./agent-mention";
import { compactHistoryMessageContent, hasAttachmentBlock } from "./agent-history";
import {
  MAX_TOTAL_ATTACHMENT_INJECT_CHARS,
  buildAttachmentInjection,
  clearAgentFiles,
  discardQueuedAttachments,
  filesForTab,
  hasDesignSpecSource,
  hasPendingAttachments,
  markAttachmentsInjected,
  markAttachmentsQueued,
  pendingAttachmentsForTab,
  refreshDesignSpec,
  updateDesignSpecInjection,
  type AgentDesignSpec,
  type AgentFileAttachment,
} from "./agent-files";

export const MAX_AGENT_QUEUE = 12;

export type AgentErrorInfo = { code: AiErrorCode; status: number | null; detail: string | null };

export interface AgentNodeContext {
  id: string;
  name: string;
  type: string;
}

export interface AgentQueuedMessage {
  id: string;
  text: string;
  images: AgentImageAttachment[];
  /** 入队时快照的文件附件（只属于这一条队列消息；执行时注入，不读全局 pending） */
  files: AgentFileAttachment[];
  /** 入队时快照的选中节点上下文（只发给模型 id，界面显示名称 / 类型） */
  node: AgentNodeContext | null;
}

export interface AgentImageAttachment {
  id: string;
  dataUrl: string;
  mime: string;
  name: string;
  width: number;
  height: number;
}

export interface AgentToolStep {
  id: string;
  callId: string;
  name: string;
  args: string;
  argsSummary: string;
  status: "running" | "success" | "error";
  result: string;
  error: string;
  expanded: boolean;
}

export interface AgentUserFileRef {
  name: string;
  kind: string;
  pages?: number;
  truncated?: boolean;
}

export interface AgentUserTurn {
  id: string;
  role: "user";
  text: string;
  images: AgentImageAttachment[];
  /** 本次消息自动带入请求的会话附件（只作界面展示，内容已在请求历史里） */
  files?: AgentUserFileRef[];
  /** 发送时快照的选中节点上下文（发给模型只含 id，界面显示名称 / 类型） */
  node?: AgentNodeContext;
}

export interface AgentAssistantTurn {
  id: string;
  role: "assistant";
  text: string;
  reasoning: string;
  steps: AgentToolStep[];
  status: "streaming" | "done" | "stopped" | "error";
  error: AgentErrorInfo | null;
  expandedReasoning: boolean;
}

export interface AgentNoticeTurn {
  id: string;
  role: "notice";
}

export type AgentTurn = AgentUserTurn | AgentAssistantTurn | AgentNoticeTurn;

export type AgentStatus = "idle" | "running" | "stopped" | "error";

export interface AgentConversation {
  tabId: string;
  /** 会话级稳定 ID，用作 OpenCode Go 的 x-opencode-session（新会话换新 ID） */
  sessionId: string;
  /** 当前模型的全局 key（providerId::modelId） */
  modelId: string | null;
  turns: AgentTurn[];
  draft: string;
  /** 草稿里已插入的 `@文件名` token 范围（contenteditable 序列化兼容数据） */
  mentionSpans: MentionSpan[];
  /** 发送 / 入队或点 × 后暂停自动节点上下文，选区变化时复位 */
  nodeContextDismissed: boolean;
  attachments: AgentImageAttachment[];
  /** 运行中回车入队的消息（只在内存里，按标签保留，关标签/新会话清空） */
  queue: AgentQueuedMessage[];
  /** 出错后暂停队列，重试/继续成功后自动恢复 */
  queuePaused: boolean;
  running: boolean;
  stopping: boolean;
  stopRequested: boolean;
  runId: string | null;
  status: AgentStatus;
  canContinue: boolean;
  canRetry: boolean;
  error: AgentErrorInfo | null;
  compressed: boolean;
  lastPromptTokens: number | null;
  measuredHistoryLength: number;
}

export const aiUi = reactive({
  loaded: false,
  state: null as AiState | null,
});

export const conversationMap = reactive<Record<string, AgentConversation>>({});

/** 原始 OpenAI 消息存在非响应式 Map 里，避免把大图和工具全文塞进 Vue 代理。 */
const histories = new Map<string, AiChatMessage[]>();
const streamTargets = new Map<string, { tabId: string; turnId: string }>();
const TOOLS = toOpenAITools() as AiToolDefinition[];
const KEEP_RECENT_TOOL_RESULTS = 6;
const MAX_OUTPUT_RESERVE = 16_384;
const COMPACT_RATIO = 0.7;
/** design.md 区块自身的标题与截断提示预留（保守估算） */
const DESIGN_SPEC_RESERVED_TOKENS = 256;
let seq = 0;
let installedCleanup: (() => void) | null = null;

function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

function findModel(modelKey: string | null): AiModelInfo | undefined {
  if (!modelKey) return undefined;
  const model = aiUi.state?.models.find((item) => item.key === modelKey);
  return model && model.toolCall !== false ? model : undefined;
}

export function conversationModel(conv: AgentConversation | null | undefined): AiModelInfo | undefined {
  return conv ? findModel(conv.modelId) : undefined;
}

export function conversationSupportsVision(conv: AgentConversation | null | undefined): boolean {
  return conversationModel(conv)?.vision === true;
}

export function aiErrorMessage(error: AgentErrorInfo | null | undefined): string {
  if (!error) return "";
  const key = `ai.error.${error.code}` as MessageKey;
  const base = t(key);
  return error.detail ? `${base} (${error.detail})` : base;
}

export function modelBadgeKey(model: AiModelInfo | undefined): MessageKey {
  return model?.vision ? "ai.model.vision" : "ai.model.textOnly";
}

function newSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `sqraft_${crypto.randomUUID()}`;
  }
  return nextId("session");
}

function newConversation(tabId: string, modelId: string | null): AgentConversation {
  return reactive({
    tabId,
    sessionId: newSessionId(),
    modelId,
    turns: [] as AgentTurn[],
    draft: "",
    mentionSpans: [] as MentionSpan[],
    nodeContextDismissed: false,
    attachments: [] as AgentImageAttachment[],
    queue: [] as AgentQueuedMessage[],
    queuePaused: false,
    running: false,
    stopping: false,
    stopRequested: false,
    runId: null,
    status: "idle" as AgentStatus,
    canContinue: false,
    canRetry: false,
    error: null,
    compressed: false,
    lastPromptTokens: null,
    measuredHistoryLength: 0,
  });
}

export function ensureConversation(tabId: string): AgentConversation {
  const existing = conversationMap[tabId];
  if (existing) return existing;
  const conv = newConversation(tabId, aiUi.state?.selectedModel ?? null);
  conversationMap[tabId] = conv;
  histories.set(tabId, []);
  void refreshDesignSpec(tabId);
  return conv;
}

export function getConversation(tabId: string): AgentConversation | undefined {
  return conversationMap[tabId];
}

export function applyAiState(next: AiState): void {
  aiUi.state = next;
  aiUi.loaded = true;
  for (const conv of Object.values(conversationMap)) {
    const valid = conv.modelId
      ? next.models.some((model) => model.key === conv.modelId && model.toolCall !== false)
      : false;
    if (!valid) {
      conv.modelId =
        next.selectedModel &&
        next.models.some((model) => model.key === next.selectedModel && model.toolCall !== false)
          ? next.selectedModel
          : null;
    }
  }
}

export async function syncAgentSettings(): Promise<void> {
  try {
    const next = await window.sqraft.ai.state();
    applyAiState(next);
  } catch {
    aiUi.loaded = true;
  }
}

function disposeConversation(tabId: string): void {
  const conv = conversationMap[tabId];
  if (conv?.running) {
    conv.stopRequested = true;
    if (conv.runId) window.sqraft.ai.abort(conv.runId);
  }
  for (const [runId, target] of streamTargets) {
    if (target.tabId === tabId) streamTargets.delete(runId);
  }
  histories.delete(tabId);
  if (conv) clearAgentClipboardSnapshotForSession(conv.sessionId);
  clearAgentFiles(tabId);
  clearAgentUnread(tabId);
  delete conversationMap[tabId];
}

/** 清空队列并丢弃这些队列项对应的文件附件（已入队的附件隐藏着，不再回到草稿）。 */
function clearQueuedMessages(conv: AgentConversation): void {
  const ids = new Set(conv.queue.map((item) => item.id));
  if (ids.size > 0) discardQueuedAttachments(conv.tabId, ids);
  conv.queue = [];
  conv.queuePaused = false;
}

export function stopAgent(tabId: string): void {
  const conv = conversationMap[tabId];
  if (!conv) return;
  // 停止是停止全部：立即清空该标签的待发送队列（包括出错暂停的队列）
  clearQueuedMessages(conv);
  if (!conv.running) return;
  conv.stopRequested = true;
  conv.stopping = true;
  if (conv.runId) window.sqraft.ai.abort(conv.runId);
}

export function newConversationForTab(tabId: string): void {
  const current = conversationMap[tabId];
  // 运行中不允许新会话：先停止再新建，避免误点清空正在进行的对话
  if (current?.running) return;
  const modelId = current?.modelId ?? aiUi.state?.selectedModel ?? null;
  if (current) clearAgentClipboardSnapshotForSession(current.sessionId);
  histories.set(tabId, []);
  clearAgentFiles(tabId);
  clearAgentUnread(tabId);
  conversationMap[tabId] = newConversation(tabId, modelId);
  void refreshDesignSpec(tabId);
}

export function setAgentModel(tabId: string, modelKey: string): void {
  const conv = ensureConversation(tabId);
  if (conv.running) return;
  if (!aiUi.state?.models.some((model) => model.key === modelKey && model.toolCall !== false)) return;
  conv.modelId = modelKey;
  if (aiUi.state) aiUi.state.selectedModel = modelKey;
  void window.sqraft.ai.setModel(modelKey).then(applyAiState).catch(() => undefined);
}

export function removeConversationAttachment(tabId: string, attachmentId: string): void {
  const conv = conversationMap[tabId];
  if (!conv) return;
  conv.attachments = conv.attachments.filter((item) => item.id !== attachmentId);
}

/** 运行中入队：把当前草稿与附件移入队列并清空输入区；非运行态/无效/队列满返回 false。 */
export function enqueueAgentMessage(
  tabId: string,
  rawText: string,
  images: AgentImageAttachment[] = [],
  nodeContext: AgentNodeContext | null = null,
): boolean {
  const conv = conversationMap[tabId];
  const text = rawText.trim();
  const pendingFiles = pendingAttachmentsForTab(tabId);
  if (
    !conv ||
    !conv.running ||
    conv.stopRequested ||
    conv.stopping ||
    (!text && images.length === 0 && !pendingFiles.some((file) => file.content.length > 0))
  ) {
    return false;
  }
  if (conv.queue.length >= MAX_AGENT_QUEUE) return false;
  if (!aiUi.state?.configured) return false;
  if (!findModel(conv.modelId)) return false;
  if (images.length > MAX_AGENT_IMAGES) return false;
  if (images.length > 0 && !conversationSupportsVision(conv)) return false;
  const queueId = nextId("queued");
  const files = pendingFiles.map((file) => ({ ...file }));
  conv.queue.push({
    id: queueId,
    text,
    images: images.map((image) => ({ ...image })),
    files,
    node: nodeContext ? { ...nodeContext } : null,
  });
  markAttachmentsQueued(
    tabId,
    files.map((file) => file.id),
    queueId,
  );
  conv.draft = "";
  conv.mentionSpans = [];
  conv.attachments = [];
  if (nodeContext) conv.nodeContextDismissed = true;
  return true;
}

export function removeQueuedMessage(tabId: string, id: string): void {
  const conv = conversationMap[tabId];
  if (!conv) return;
  const removed = conv.queue.some((item) => item.id === id);
  conv.queue = conv.queue.filter((item) => item.id !== id);
  if (removed) discardQueuedAttachments(tabId, new Set([id]));
  if (conv.queue.length === 0) conv.queuePaused = false;
}

export function clearQueue(tabId: string): void {
  const conv = conversationMap[tabId];
  if (!conv) return;
  clearQueuedMessages(conv);
}

/** 顶栏 Agent 按钮 / 视图菜单 / 快捷键：切换右下角 Agent 卡片显隐。 */
export function toggleAgentPanelAction(): void {
  const next = !panelsUi.agent;
  setAgentPanelOpen(next);
  if (!next) return;
  void syncAgentSettings();
  const session = activeSession();
  if (session.kind === "doc") ensureConversation(session.id);
}

/* ---------- 上下文与请求组装 ---------- */

function estimateStringTokens(text: string): number {
  // 保守估算：中文约 1 字 1 token，英文按 2 字符/token；统一按 1.5 字符/token 偏保守
  return Math.ceil(text.length / 1.5);
}

function estimateContentTokens(content: AiChatMessage["content"]): number {
  if (content == null) return 0;
  if (typeof content === "string") return estimateStringTokens(content);
  let total = 0;
  for (const part of content) {
    if (part.type === "text") total += estimateStringTokens(part.text);
    else total += 1200; // 图片按保守 token 预算，具体取决于供应商
  }
  return total;
}

function estimateMessageTokens(message: AiChatMessage): number {
  let total = estimateContentTokens(message.content);
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      total += estimateStringTokens(call.function.name) + estimateStringTokens(call.function.arguments);
    }
  }
  return total;
}

function estimateMessagesTokens(messages: AiChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

function mapContentForModel(content: AiChatMessage["content"], vision: boolean): AiChatMessage["content"] {
  if (!vision && Array.isArray(content)) {
    return content.map((part) =>
      part.type === "image_url"
        ? { type: "text" as const, text: "[Image omitted: the current model does not support image input]" }
        : part,
    );
  }
  return content;
}

function systemPrompt(session: TabSession, designSpec: AgentDesignSpec | null = null): string {
  const doc = session.store.doc;
  const pageNode = session.view.activePageId ? doc.nodes[session.view.activePageId] : null;
  return [
    "You are Sqraft's built-in design agent.",
    "Edit only the current document tab via the provided tools; never claim an action you did not call.",
    "Do exactly what the user requested for the target node(s), nothing more: no unrelated improvements, extra nodes/tokens/pages/renames/cleanup or design-system changes.",
    "Use <selected_node_context> node_id directly (do not call get_selection) and the Active tab id below as tabId (do not call app_state just to fetch it). Minimize tool calls and stop once done.",
    "Inspect only when needed: update the identified node with only changed fields; use at most one targeted search_nodes/read_document when current values are truly needed; do not scan the whole document first. Prefer Token references when a design system exists (strict Token mode rejects literal colors).",
    "Do not open/save/export/switch files or tabs (the user does these); every write tool call is one undo step.",
    "Call screenshot at most once, only when the user asks to see the result or complex layout/image rendering needs visual verification (format=\"text\" for non-vision models); never screenshot/read back simple edits to self-check.",
    "Tool failures come back as tool results — read and correct the next call; stop and ask the user after the same failure twice.",
    "Reply in the user's language concisely and summarize actual changes; if an ambiguous request could affect multiple nodes, ask one short clarifying question.",
    "For local project files use list_files / read_file; attachments are auto-extracted into the user message (do not read_file unless truncated or another file is needed). write_file is restricted to design.md in the document folder; never claim to edit other files.",
    "",
    "Current environment:",
    `- Active tab id: ${session.id} (${tabLabel(session)})`,
    `- Active page: ${pageNode?.type === "page" ? `${pageNode.id} (${pageNode.name})` : "none"}`,
    `- Strict tokens: ${doc.strictTokens === true ? "on" : "off"}`,
    `- Attached files: ${filesForTab(session.id)
      .filter((file) => file.status === "ready" && !file.queuedFor)
      .map((file) => {
        const meta: string[] = [file.kind];
        if (typeof file.pages === "number") meta.push(`${file.pages} pages`);
        if (file.truncated === true) meta.push("truncated");
        return `${file.name} (${meta.join(", ")})`;
      })
      .join("; ") || "none"}`,
    `- Design spec: ${
      designSpec
        ? `${designSpec.source}${
            designSpec.truncated
              ? ` (truncated to ${designSpec.content.length} of ${designSpec.totalChars ?? designSpec.content.length} chars for the current model context)`
              : ""
          }`
        : "none"
    }`,
    ...(designSpec
      ? [
          "",
          "## UI design specification (design.md)",
          "Read-only reference for UI decisions unless the user explicitly asks to update design.md.",
          designSpec.content,
          ...(designSpec.truncated
            ? ["[design.md truncated to fit the current model context; use read_file to inspect the rest if needed]"]
            : []),
        ]
      : []),
  ].join("\n");
}

function buildRequestMessages(
  conv: AgentConversation,
  session: TabSession,
  model: AiModelInfo,
  designSpec: AgentDesignSpec | null = null,
): AiChatMessage[] {
  const history = histories.get(conv.tabId) ?? [];
  const vision = model.vision === true;
  const mapped = history.map((message): AiChatMessage => {
    if (message.role === "assistant") {
      return {
        role: "assistant",
        content: message.content === undefined ? null : mapContentForModel(message.content, vision),
        ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      };
    }
    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.tool_call_id,
        content: typeof message.content === "string" ? message.content : "",
      };
    }
    return { role: message.role, content: mapContentForModel(message.content, vision) };
  });
  return [{ role: "system", content: systemPrompt(session, designSpec) }, ...mapped];
}

function currentPromptTokens(conv: AgentConversation, messages: AiChatMessage[]): number {
  const history = histories.get(conv.tabId) ?? [];
  if (conv.lastPromptTokens !== null && conv.measuredHistoryLength <= history.length) {
    const added = history.slice(conv.measuredHistoryLength);
    return conv.lastPromptTokens + estimateMessagesTokens(added);
  }
  return estimateMessagesTokens(messages);
}

function shouldCompact(conv: AgentConversation, model: AiModelInfo, messages: AiChatMessage[]): boolean {
  const reserve = Math.min(model.maxOutput, MAX_OUTPUT_RESERVE);
  const prompt = currentPromptTokens(conv, messages);
  return prompt + reserve > model.contextWindow * COMPACT_RATIO;
}

function compactHistory(
  conv: AgentConversation,
  keepRecentToolResults: number,
  keepRecentAttachments = Number.MAX_SAFE_INTEGER,
): boolean {
  const history = histories.get(conv.tabId);
  if (!history) return false;
  let changed = false;

  const toolIndices: number[] = [];
  history.forEach((message, index) => {
    if (message.role === "tool") toolIndices.push(index);
  });
  if (toolIndices.length > 0) {
    const keep = new Set(toolIndices.slice(Math.max(0, toolIndices.length - keepRecentToolResults)));
    for (const index of toolIndices) {
      if (keep.has(index)) continue;
      const message = history[index]!;
      if (message.content === "[Earlier tool result compacted]") continue;
      history[index] = { ...message, content: "[Earlier tool result compacted]" };
      changed = true;
    }
  }

  if (keepRecentAttachments < Number.MAX_SAFE_INTEGER) {
    const attachmentIndices: number[] = [];
    history.forEach((message, index) => {
      if (message.role === "user" && hasAttachmentBlock(message.content)) attachmentIndices.push(index);
    });
    const keepAttachments = new Set(
      attachmentIndices.slice(Math.max(0, attachmentIndices.length - keepRecentAttachments)),
    );
    for (const index of attachmentIndices) {
      if (keepAttachments.has(index)) continue;
      const message = history[index]!;
      const compacted = compactHistoryMessageContent(message.content);
      if (!compacted.changed) continue;
      history[index] = { ...message, content: compacted.content };
      changed = true;
    }
  }

  if (changed) {
    // 压缩后实际 token 已变化，下轮按新历史重新估算
    conv.lastPromptTokens = null;
    conv.measuredHistoryLength = 0;
  }
  return changed;
}

/**
 * 按当前模型上下文动态裁剪 design.md：完整文件最多 1MB，只有当「70% 窗口 − 输出预留 − 其余消息估算」
 * 放不下时才截断；普通大小的 design.md 会完整注入。返回带截断标记的副本，不改缓存中的完整内容。
 */
function fitDesignSpec(
  conv: AgentConversation,
  session: TabSession,
  model: AiModelInfo,
  designSpec: AgentDesignSpec | null,
): AgentDesignSpec | null {
  if (!designSpec) return null;
  const baseMessages = buildRequestMessages(conv, session, model, null);
  const baseTokens = estimateMessagesTokens(baseMessages);
  const reserve = Math.min(model.maxOutput, MAX_OUTPUT_RESERVE);
  const threshold = Math.floor(model.contextWindow * COMPACT_RATIO);
  const availableTokens = Math.max(
    0,
    threshold - reserve - baseTokens - DESIGN_SPEC_RESERVED_TOKENS,
  );
  const maxChars = Math.max(0, Math.floor(availableTokens * 1.5));
  const totalChars = designSpec.content.length;
  const truncated = designSpec.truncated || totalChars > maxChars;
  const content = totalChars > maxChars ? designSpec.content.slice(0, maxChars) : designSpec.content;
  return { ...designSpec, content, truncated, totalChars };
}

function recordDesignSpecInjection(
  conv: AgentConversation,
  designSpec: AgentDesignSpec | null,
  fitted: AgentDesignSpec | null,
): void {
  if (!designSpec) return;
  updateDesignSpecInjection(conv.tabId, {
    truncated: fitted?.truncated === true,
    injectedChars: fitted?.content.length ?? 0,
    totalChars: designSpec.content.length,
  });
}

function maybeCompact(
  conv: AgentConversation,
  session: TabSession,
  model: AiModelInfo,
  designSpec: AgentDesignSpec | null = null,
): AiChatMessage[] {
  let fitted = fitDesignSpec(conv, session, model, designSpec);
  let messages = buildRequestMessages(conv, session, model, fitted);
  if (!shouldCompact(conv, model, messages)) {
    recordDesignSpecInjection(conv, designSpec, fitted);
    return messages;
  }
  let changed = false;
  for (const keep of [KEEP_RECENT_TOOL_RESULTS, 3, 1, 0]) {
    if (!compactHistory(conv, keep)) continue;
    changed = true;
    fitted = fitDesignSpec(conv, session, model, designSpec);
    messages = buildRequestMessages(conv, session, model, fitted);
    if (!shouldCompact(conv, model, messages)) break;
  }
  if (shouldCompact(conv, model, messages)) {
    for (const keepAttachments of [1, 0]) {
      if (!compactHistory(conv, 0, keepAttachments)) continue;
      changed = true;
      fitted = fitDesignSpec(conv, session, model, designSpec);
      messages = buildRequestMessages(conv, session, model, fitted);
      if (!shouldCompact(conv, model, messages)) break;
    }
  }
  if (changed) {
    conv.compressed = true;
    const last = conv.turns.at(-1);
    if (last?.role !== "notice") {
      conv.turns.push({ id: nextId("notice"), role: "notice" });
    }
  }
  recordDesignSpecInjection(conv, designSpec, fitted);
  return messages;
}

/* ---------- 运行循环 ---------- */

function parseToolArgs(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Tool arguments must be a JSON object." };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: `Invalid JSON arguments: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function argsSummary(args: Record<string, unknown>): string {
  const clone = { ...args };
  delete clone.tabId;
  const text = JSON.stringify(clone);
  if (!text || text === "{}") return "{}";
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function appendAssistantHistory(conv: AgentConversation, message: AiAssistantResultLike): void {
  const history = histories.get(conv.tabId);
  if (!history) return;
  const assistant: AiChatMessage = {
    role: "assistant",
    content: message.content || (message.toolCalls.length > 0 ? null : ""),
  };
  if (message.toolCalls.length > 0) assistant.tool_calls = message.toolCalls;
  history.push(assistant);
}

interface AiAssistantResultLike {
  content: string;
  toolCalls: AiToolCall[];
  usage: { promptTokens: number | null; completionTokens: number | null } | null;
}

function recordUsage(conv: AgentConversation, message: AiAssistantResultLike, measuredHistoryLength: number): void {
  if (!message.usage) return;
  if (message.usage.promptTokens !== null) {
    conv.lastPromptTokens = message.usage.promptTokens;
    conv.measuredHistoryLength = measuredHistoryLength;
  }
}

function markStopped(conv: AgentConversation, turn?: AgentAssistantTurn): void {
  conv.running = false;
  conv.stopping = false;
  conv.runId = null;
  conv.status = "stopped";
  conv.canContinue = true;
  conv.canRetry = false;
  // 停止后不再消费任何排队消息；防御性再清一次，避免收口期间残留
  conv.queue = [];
  conv.queuePaused = false;
  if (turn) turn.status = "stopped";
}

function removeEmptyAssistantTurn(conv: AgentConversation, turn: AgentAssistantTurn): void {
  const index = conv.turns.findIndex((item) => item.id === turn.id);
  if (index >= 0 && turn.steps.length === 0) {
    conv.turns.splice(index, 1);
  }
}

type AgentRunOutcome = "done" | "stopped" | "error";

async function runLoop(conv: AgentConversation, session: TabSession): Promise<AgentRunOutcome> {
  conv.running = true;
  conv.stopping = false;
  conv.stopRequested = false;
  conv.status = "running";
  conv.error = null;
  conv.canContinue = false;
  conv.canRetry = false;
  const history = histories.get(conv.tabId) ?? [];
  histories.set(conv.tabId, history);

  try {
    for (;;) {
      if (conv.stopRequested || conversationMap[conv.tabId] !== conv) {
        markStopped(conv);
        return "stopped";
      }
      const model = findModel(conv.modelId);
      if (!model) {
        conv.running = false;
        conv.runId = null;
        conv.status = "error";
        conv.error = { code: "invalidModel", status: null, detail: null };
        conv.canRetry = true;
        return "error";
      }
      const designSpec = hasDesignSpecSource(conv.tabId) ? await refreshDesignSpec(conv.tabId) : null;
      if (conv.stopRequested || conversationMap[conv.tabId] !== conv) {
        markStopped(conv);
        return "stopped";
      }
      const messages = maybeCompact(conv, session, model, designSpec);
      const assistantTurn: AgentAssistantTurn = reactive({
        id: nextId("assistant"),
        role: "assistant" as const,
        text: "",
        reasoning: "",
        steps: [] as AgentToolStep[],
        status: "streaming" as const,
        error: null,
        expandedReasoning: false,
      });
      conv.turns.push(assistantTurn);
      const runId = nextId("run");
      conv.runId = runId;
      streamTargets.set(runId, { tabId: conv.tabId, turnId: assistantTurn.id });

      let result;
      try {
        result = await window.sqraft.ai.chat({
          id: runId,
          sessionId: conv.sessionId,
          providerId: model.providerId,
          model: model.id,
          messages,
          tools: TOOLS,
        });
      } catch (error) {
        result = {
          ok: false as const,
          code: "unknown" as const,
          status: null,
          detail: error instanceof Error ? error.message : String(error),
        };
      } finally {
        streamTargets.delete(runId);
      }

      if (conversationMap[conv.tabId] !== conv) return "stopped";

      if (!result.ok) {
        if (result.code === "cancelled" || conv.stopRequested) {
          removeEmptyAssistantTurn(conv, assistantTurn);
          if (conversationMap[conv.tabId] === conv) markStopped(conv);
          return "stopped";
        }
        removeEmptyAssistantTurn(conv, assistantTurn);
        conv.running = false;
        conv.runId = null;
        conv.status = "error";
        conv.error = { code: result.code, status: result.status, detail: result.detail };
        conv.canRetry = true;
        conv.canContinue = false;
        return "error";
      }

      const message = result.message;
      assistantTurn.text = message.content;
      assistantTurn.reasoning = message.reasoning;
      assistantTurn.expandedReasoning = false;
      const like: AiAssistantResultLike = {
        content: message.content,
        toolCalls: message.toolCalls,
        usage: message.usage,
      };
      const measuredLength = history.length;
      appendAssistantHistory(conv, like);
      recordUsage(conv, like, measuredLength);

      if (message.toolCalls.length === 0) {
        assistantTurn.status = "done";
        conv.running = false;
        conv.runId = null;
        conv.status = "idle";
        conv.canContinue = false;
        conv.canRetry = false;
        conv.error = null;
        return "done";
      }

      for (let callIndex = 0; callIndex < message.toolCalls.length; callIndex += 1) {
        const call = message.toolCalls[callIndex]!;
        if (conv.stopRequested) {
          for (const pending of message.toolCalls.slice(callIndex)) {
            history.push({
              role: "tool",
              tool_call_id: pending.id,
              content: "Cancelled before execution.",
            });
          }
          assistantTurn.status = "stopped";
          markStopped(conv, assistantTurn);
          return "stopped";
        }
        const parsed = parseToolArgs(call.function.arguments);
        const step: AgentToolStep = reactive({
          id: nextId("step"),
          callId: call.id,
          name: call.function.name,
          args: call.function.arguments,
          argsSummary: parsed.ok ? argsSummary(parsed.value) : (call.function.arguments || "{}").slice(0, 120),
          status: "running" as const,
          result: "",
          error: "",
          expanded: false,
        });
        assistantTurn.steps.push(step);
        if (!parsed.ok) {
          step.status = "error";
          step.error = parsed.error;
          history.push({
            role: "tool",
            tool_call_id: call.id,
            content: `Error: ${parsed.error}`,
          });
          continue;
        }
        const args = { ...parsed.value };
        if (call.function.name === "screenshot" && model.vision !== true) {
          args.format = "text";
        }
        const outcome = await runBuiltInAgentTool(session, call.function.name, args);
        if (conversationMap[conv.tabId] !== conv) return "stopped";
        if (outcome.ok) {
          step.status = "success";
          let toolContent = outcome.value ?? "";
          let uiResult = toolContent;
          // 视觉模型：把 screenshot 的 data URL 拆成下一条 user 图片消息，避免把 base64 当文本喂给模型
          if (call.function.name === "screenshot" && model.vision === true && toolContent) {
            try {
              const parsed = JSON.parse(toolContent) as { image?: unknown };
              if (typeof parsed.image === "string" && parsed.image.startsWith("data:image/")) {
                toolContent = JSON.stringify({ ok: true, image: "[PNG screenshot attached in the next message]" });
                uiResult = toolContent;
                history.push({ role: "tool", tool_call_id: call.id, content: toolContent });
                history.push({
                  role: "user",
                  content: [
                    { type: "text", text: "Screenshot of the current canvas:" },
                    { type: "image_url", image_url: { url: parsed.image } },
                  ],
                });
                step.result = uiResult;
                continue;
              }
            } catch {
              // 不是 JSON 就按普通结果处理
            }
          }
          step.result = uiResult;
          history.push({
            role: "tool",
            tool_call_id: call.id,
            content: toolContent,
          });
        } else {
          const error = outcome.error ?? "Tool call failed.";
          step.status = "error";
          step.error = error;
          history.push({
            role: "tool",
            tool_call_id: call.id,
            content: `Error: ${error}`,
          });
        }
      }
      assistantTurn.status = "done";
      if (conv.stopRequested) {
        markStopped(conv);
        return "stopped";
      }
    }
  } catch (error) {
    if (conversationMap[conv.tabId] === conv) {
      conv.running = false;
      conv.runId = null;
      conv.status = "error";
      conv.error = { code: "unknown", status: null, detail: error instanceof Error ? error.message : String(error) };
      conv.canRetry = true;
      conv.canContinue = false;
    }
    return "error";
  }
}

function nodeContextBlock(node: AgentNodeContext): string {
  return `<selected_node_context>\nnode_id: ${node.id}\n</selected_node_context>`;
}

function userContent(
  text: string,
  images: AgentImageAttachment[],
  attachmentBlock = "",
  nodeContext: AgentNodeContext | null = null,
): AiContent {
  const trimmed = text.trim();
  const nodeBlock = nodeContext ? nodeContextBlock(nodeContext) : "";
  const combined = [trimmed, nodeBlock, attachmentBlock].filter(Boolean).join("\n\n");
  if (images.length === 0) return combined;
  const parts: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [];
  if (combined) parts.push({ type: "text", text: combined });
  for (const image of images) parts.push({ type: "image_url", image_url: { url: image.dataUrl } });
  return parts;
}

function attachmentInjectBudget(conv: AgentConversation): number {
  const model = findModel(conv.modelId);
  const contextWindow = model?.contextWindow ?? 128_000;
  const budget = Math.floor(contextWindow * 0.25 * 1.5);
  return Math.max(4_000, Math.min(MAX_TOTAL_ATTACHMENT_INJECT_CHARS, budget));
}

async function runUserMessage(
  conv: AgentConversation,
  session: TabSession,
  rawText: string,
  images: AgentImageAttachment[],
  queuedFiles?: AgentFileAttachment[],
  nodeContext: AgentNodeContext | null = null,
): Promise<AgentRunOutcome> {
  const text = rawText.trim();
  const attachments = images.map((image) => ({ ...image }));
  const sourceFiles = queuedFiles ?? pendingAttachmentsForTab(conv.tabId);
  const pendingFiles = sourceFiles.filter(
    (file) => file.status === "ready" && file.content.length > 0,
  );
  const attachmentBlock = buildAttachmentInjection(pendingFiles, attachmentInjectBudget(conv));
  const userFiles = pendingFiles.map((file) => ({
    name: file.name,
    kind: file.kind,
    ...(typeof file.pages === "number" ? { pages: file.pages } : {}),
    ...(file.truncated === true ? { truncated: true } : {}),
  }));
  conv.turns.push({
    id: nextId("user"),
    role: "user",
    text,
    images: attachments,
    ...(userFiles.length > 0 ? { files: userFiles } : {}),
    ...(nodeContext ? { node: { ...nodeContext } } : {}),
  });
  const history = histories.get(conv.tabId) ?? [];
  histories.set(conv.tabId, history);
  history.push({
    role: "user",
    content: userContent(text, attachments, attachmentBlock, nodeContext),
  });
  markAttachmentsInjected(
    conv.tabId,
    queuedFiles ? queuedFiles.map((file) => file.id) : pendingFiles.map((file) => file.id),
  );
  conv.error = null;
  return runLoop(conv, session);
}

/** 把队首消息依次作为新的用户消息发送；出错时暂停，用户停止则清空并终止。 */
async function consumeQueue(conv: AgentConversation, session: TabSession): Promise<void> {
  while (conversationMap[conv.tabId] === conv && !conv.queuePaused && !conv.stopRequested) {
    const next = conv.queue.shift();
    if (!next) return;
    const outcome = await runUserMessage(conv, session, next.text, next.images, next.files, next.node);
    if (conversationMap[conv.tabId] !== conv) return;
    if (outcome === "error") {
      conv.queuePaused = conv.queue.length > 0;
      return;
    }
    if (outcome === "stopped") {
      conv.queue = [];
      conv.queuePaused = false;
      return;
    }
  }
}

function windowHasFocus(): boolean {
  return typeof document === "undefined" || typeof document.hasFocus !== "function"
    ? true
    : document.hasFocus();
}

function lastAssistantText(conv: AgentConversation): string {
  for (let index = conv.turns.length - 1; index >= 0; index -= 1) {
    const turn = conv.turns[index]!;
    if (turn.role === "assistant" && turn.text.trim()) return turn.text;
  }
  return "";
}

/** 队列全部跑完 / 出错收尾后：仅当结果不可见时提醒（应用内 toast + 顶栏完成点；窗口失焦时再发系统通知）。 */
function notifyAgentCompletion(conv: AgentConversation, kind: AgentCompletionKind): void {
  const session = findTab(conv.tabId);
  if (!session || session.kind !== "doc") return;
  const focused = windowHasFocus();
  const visible = {
    activeTabId: activeSession().id,
    panelOpen: panelsUi.agent,
    windowFocused: focused,
  };
  if (!shouldNotifyCompletion(conv.tabId, visible)) return;
  const name = tabLabel(session);
  const isError = kind === "error";
  markAgentUnread(conv.tabId, kind);
  showToast(t(isError ? "ai.notify.error" : "ai.notify.done", { name }), isError ? "error" : "info");
  if (focused) return;
  const title = t(isError ? "ai.notify.titleError" : "ai.notify.titleDone");
  const detail = isError ? aiErrorMessage(conv.error) : summarizeAssistantReply(lastAssistantText(conv));
  const body = detail ? `${name} — ${detail}` : name;
  const notify = window.sqraft.app?.notifyAgent;
  if (typeof notify === "function") {
    try {
      void notify.call(window.sqraft.app, { tabId: conv.tabId, title, body }).catch(() => undefined);
    } catch {
      /* 通知失败不影响已完成的结果 */
    }
  }
}

/** 每轮运行结束后的统一收口：正常完成续跑队列，出错暂停队列，用户停止则清空队列并停在已停止。 */
async function afterRun(conv: AgentConversation, session: TabSession, outcome: AgentRunOutcome): Promise<void> {
  if (conversationMap[conv.tabId] !== conv) return;
  if (outcome === "stopped") {
    clearQueuedMessages(conv);
    return;
  }
  if (outcome === "error") {
    conv.queuePaused = conv.queue.length > 0;
    notifyAgentCompletion(conv, "error");
    return;
  }
  conv.queuePaused = false;
  await consumeQueue(conv, session);
  if (conversationMap[conv.tabId] !== conv) return;
  if (conv.status === "idle") notifyAgentCompletion(conv, "done");
  else if (conv.status === "error") notifyAgentCompletion(conv, "error");
}

export async function sendAgentMessage(
  tabId: string,
  rawText: string,
  images: AgentImageAttachment[] = [],
  nodeContext: AgentNodeContext | null = null,
): Promise<boolean> {
  const conv = ensureConversation(tabId);
  const text = rawText.trim();
  if (conv.running || (!text && images.length === 0 && !hasPendingAttachments(tabId))) return false;
  const session = activeSession();
  if (session.kind !== "doc" || session.id !== tabId) return false;
  if (!aiUi.state?.configured) {
    conv.error = { code: "notConfigured", status: null, detail: null };
    conv.status = "error";
    conv.canRetry = false;
    return false;
  }
  if (!findModel(conv.modelId)) {
    conv.error = { code: "invalidModel", status: null, detail: null };
    conv.status = "error";
    conv.canRetry = false;
    return false;
  }
  conv.draft = "";
  conv.mentionSpans = [];
  conv.attachments = [];
  if (nodeContext) conv.nodeContextDismissed = true;
  const outcome = await runUserMessage(conv, session, text, images, undefined, nodeContext);
  await afterRun(conv, session, outcome);
  return true;
}

export async function continueAgent(tabId: string): Promise<void> {
  const conv = conversationMap[tabId];
  if (!conv || conv.running || !conv.canContinue) return;
  const session = activeSession();
  if (session.kind !== "doc" || session.id !== tabId) return;
  const history = histories.get(tabId) ?? [];
  if (history.length === 0) return;
  const outcome = await runLoop(conv, session);
  await afterRun(conv, session, outcome);
}

export async function retryAgent(tabId: string): Promise<void> {
  const conv = conversationMap[tabId];
  if (!conv || conv.running || !conv.canRetry) return;
  const session = activeSession();
  if (session.kind !== "doc" || session.id !== tabId) return;
  const history = histories.get(tabId) ?? [];
  if (history.length === 0) return;
  const outcome = await runLoop(conv, session);
  await afterRun(conv, session, outcome);
}

/** 安装全局订阅：流式增量、状态推送、关标签清理。返回卸载函数。 */
export function installAgent(): () => void {
  installedCleanup?.();
  const offStream = window.sqraft.ai.onStream((event) => {
    const target = streamTargets.get(event.id);
    if (!target) return;
    const conv = conversationMap[target.tabId];
    const turn = conv?.turns.find((item) => item.id === target.turnId);
    if (!turn || turn.role !== "assistant") return;
    if (event.kind === "text") turn.text += event.delta;
    else turn.reasoning += event.delta;
  });
  const offState = window.sqraft.ai.onStateChanged((next) => applyAiState(next));
  const cleanWatch = watch(
    () =>
      docTabs()
        .map((tab) => tab.id)
        .join("\u0000"),
    () => {
      const alive = new Set(docTabs().map((tab) => tab.id));
      for (const id of Object.keys(conversationMap)) {
        if (!alive.has(id)) disposeConversation(id);
      }
    },
  );
  const cleanup = (): void => {
    offStream();
    offState();
    cleanWatch();
    for (const id of Object.keys(conversationMap)) {
      const conv = conversationMap[id];
      if (conv?.running && conv.runId) window.sqraft.ai.abort(conv.runId);
    }
    if (installedCleanup === cleanup) installedCleanup = null;
  };
  installedCleanup = cleanup;
  return cleanup;
}

import.meta.hot?.dispose(() => {
  installedCleanup?.();
  installedCleanup = null;
});
