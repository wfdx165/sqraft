/**
 * 内置 Agent 的文件上下文：
 * - 会话内显式附加的文本 / Word / PPT / PDF 文件（只存内存，可移除；文档在主进程解析为文本）；
 * - 附件内容在首次随用户消息自动注入请求（无需手动或让模型调用 read_file），
 *   超出预算或提取上限时标记截断，仍可用 read_file 读取剩余部分；
 * - 当前文档同目录 design.md 自动发现（或附加的同名文件）作为 UI 设计规范；
 * - read_file / write_file / list_files 的工具执行（只给内置 Agent，不经过外部 MCP）。
 */
import { reactive } from "vue";
import type { AiWorkspaceReadInput } from "../shared/ipc";
import type { MessageKey } from "../shared/i18n";
import {
  AI_DESIGN_FILE_NAME,
  MAX_AI_DOCUMENT_BYTES,
  MAX_AI_FILE_BYTES,
  aiAttachmentKindOf,
  hasAiTextExtension,
  isAiDesignFile,
  isAiLegacyOfficeFile,
  type AiAttachmentEntryKind,
  type AiAttachmentErrorCode,
  type AiAttachmentKind,
} from "../shared/ai-files";
import { t } from "./i18n";
import { showToast } from "./toast";
import { findTab, type TabSession } from "./sessions";
import { ATTACHMENT_BLOCK_START } from "./agent-history";

export type AgentFileStatus = "parsing" | "ready";

export interface AgentFileAttachment {
  id: string;
  name: string;
  /** 原始文件字节数 */
  size: number;
  /** 提取后的文本（文本文件为 UTF-8 原文；PDF/Word/PPT 为主进程提取文本） */
  content: string;
  kind: AiAttachmentKind;
  status: AgentFileStatus;
  pages?: number;
  /** 提取文本超过上限时为 true（content 已截断） */
  truncated?: boolean;
  /** 是否已随某条用户消息自动注入请求 */
  injected?: boolean;
  /** 属于某个排队消息（queue item id）：输入框隐藏、不进入待发送列表，执行该队列项时注入 */
  queuedFor?: string;
  /** 由输入坞 `@` 选中的工作区文件（相对路径作 name；不触发 design.md 特殊分支） */
  mention?: boolean;
}

export interface AgentDesignSpec {
  /** 完整（最多 1MB 文件上限）的 design.md 文本；发送请求时按模型上下文动态截断 */
  content: string;
  source: string;
  truncated: boolean;
  totalChars?: number;
}

export interface DesignSpecUiState {
  loaded: boolean;
  source: string;
  truncated: boolean;
  injectedChars?: number;
  totalChars?: number;
}

export const attachedFilesMap = reactive<Record<string, AgentFileAttachment[]>>({});
/** 每个标签当前正在解析的占位 id；按 id 记录，避免跨会话/移除后旧任务误伤新任务计数 */
export const attachmentParsingMap = reactive<Record<string, string[]>>({});
export const designSpecUi = reactive<Record<string, DesignSpecUiState>>({});

const designSpecCache = new Map<string, AgentDesignSpec>();
const MAX_ATTACHED_FILES = 8;
/** 单个附件进入请求的文本上限（字符） */
export const MAX_ATTACHMENT_INJECT_CHARS = 30_000;
/** 一条用户消息内所有附件进入请求的总上限（字符） */
export const MAX_TOTAL_ATTACHMENT_INJECT_CHARS = 60_000;
const FILE_TOOLS = new Set(["list_files", "read_file", "write_file"]);
const FILE_TOOL_ARGS: Record<string, Set<string>> = {
  list_files: new Set(),
  read_file: new Set(["path", "startLine", "endLine"]),
  write_file: new Set(["path", "content"]),
};
let fileSeq = 0;

class AttachmentUiError extends Error {
  constructor(readonly code: AiAttachmentErrorCode) {
    super(code);
  }
}

function attachmentErrorMessage(code: AiAttachmentErrorCode): string {
  const key = `ai.input.attachmentError.${code}` as MessageKey;
  return t(key);
}

/** `@` 工作区附件的失败提示：too_large 按类型给出 1MB / 20MB 文案，其他沿用现有解析错误码文案。 */
export function workspaceAttachmentErrorMessage(kind: AiAttachmentEntryKind, code: AiAttachmentErrorCode): string {
  if (code === "too_large") {
    if (kind === "text") return t("ai.input.fileTooLarge");
    if (kind === "image") return t("ai.input.imageTooLarge");
    return t("ai.input.attachmentTooLarge");
  }
  return attachmentErrorMessage(code);
}

function assertFileToolArgs(name: string, args: Record<string, unknown>): void {
  const allowed = FILE_TOOL_ARGS[name];
  if (!allowed) return;
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) throw new Error(`${name}: 未知参数 "${key}"`);
  }
}

export function isAgentFileTool(name: string): boolean {
  return FILE_TOOLS.has(name);
}

export function workspaceRootOfPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (index < 0) return null;
  if (index === 0) return path.startsWith("/") ? "/" : null;
  return path.slice(0, index);
}

export function workspaceRootForTab(tabId: string): string | null {
  const tab = findTab(tabId);
  return workspaceRootOfPath(tab?.file.path ?? null);
}

export function filesForTab(tabId: string): AgentFileAttachment[] {
  return attachedFilesMap[tabId] ?? [];
}

export function isParsingAttachments(tabId: string): boolean {
  return (attachmentParsingMap[tabId]?.length ?? 0) > 0;
}

export function parsingAttachmentIds(tabId: string): string[] {
  return [...(attachmentParsingMap[tabId] ?? [])];
}

function markParsing(tabId: string, id: string): void {
  const current = attachmentParsingMap[tabId] ?? [];
  if (!current.includes(id)) attachmentParsingMap[tabId] = [...current, id];
}

function unmarkParsing(tabId: string, id: string): void {
  const current = attachmentParsingMap[tabId];
  if (!current) return;
  const next = current.filter((item) => item !== id);
  if (next.length > 0) attachmentParsingMap[tabId] = next;
  else delete attachmentParsingMap[tabId];
}

/** 当前草稿里待发送的附件（未注入、未入队；排除自动注入的 design.md）。 */
function isPendingAttachment(file: AgentFileAttachment): boolean {
  return file.status === "ready" && !file.injected && !file.queuedFor && !isAiDesignFile(file.name);
}

/** 尚未随消息发送、且未入队的非 design.md 附件（design.md 由系统提示单独注入）。 */
export function pendingAttachmentsForTab(tabId: string): AgentFileAttachment[] {
  return filesForTab(tabId).filter(isPendingAttachment);
}

/** 输入框上方应显示的附件 chip：草稿待发送与解析中的附件；已入队 / 已注入的基础历史不显示。 */
export function visibleFileAttachmentsForTab(tabId: string): AgentFileAttachment[] {
  return filesForTab(tabId).filter((file) => !file.injected && !file.queuedFor);
}

export function hasPendingAttachments(tabId: string): boolean {
  return pendingAttachmentsForTab(tabId).some((file) => file.content.length > 0);
}

/** 当前草稿占用的文件名额（已注入 / 已入队的附件不再占新草稿的名额）。 */
function draftAttachmentCount(files: readonly AgentFileAttachment[]): number {
  return files.filter((file) => !file.injected && !file.queuedFor).length;
}

/** 把待发送附件标记为属于某个队列项；隐藏 chip、退出 pending，执行队列项时再注入。 */
export function markAttachmentsQueued(tabId: string, ids: string[], queueId: string): void {
  if (ids.length === 0) return;
  const wanted = new Set(ids);
  const current = filesForTab(tabId);
  if (current.length === 0) return;
  attachedFilesMap[tabId] = current.map((file) =>
    wanted.has(file.id) ? { ...file, queuedFor: queueId } : file,
  );
}

/** 丢弃被移除 / 清空的队列项对应的附件（传入 queueIds 只清理这些队列项；不传清理全部 queuedFor）。 */
export function discardQueuedAttachments(tabId: string, queueIds?: ReadonlySet<string>): void {
  const current = filesForTab(tabId);
  if (current.length === 0) return;
  const next = current.filter((file) => {
    if (!file.queuedFor) return true;
    return queueIds ? !queueIds.has(file.queuedFor) : false;
  });
  if (next.length === current.length) return;
  if (next.length === 0) delete attachedFilesMap[tabId];
  else attachedFilesMap[tabId] = next;
}

/**
 * 标记附件已随消息注入：清掉 queuedFor、设 injected=true；
 * 同名旧已注入记录被新注入替换（队列中的同名未来项保留，不在这里动）。
 */
export function markAttachmentsInjected(tabId: string, ids: string[]): void {
  if (ids.length === 0) return;
  const wanted = new Set(ids);
  const current = filesForTab(tabId);
  if (current.length === 0) return;
  const names = new Set(current.filter((file) => wanted.has(file.id)).map((file) => file.name));
  const next = current
    .filter((file) => {
      if (wanted.has(file.id)) return true;
      if (file.injected && !file.queuedFor && names.has(file.name)) return false;
      return true;
    })
    .map((file) =>
      wanted.has(file.id) ? { ...file, injected: true, queuedFor: undefined } : file,
    );
  if (next.length === 0) delete attachedFilesMap[tabId];
  else attachedFilesMap[tabId] = next;
}

/**
 * 生成自动注入请求的附件文本块。
 * 预算按附件数均分（单文件不超过 MAX_ATTACHMENT_INJECT_CHARS），超出部分截断并提示可用 read_file 补读。
 */
export function buildAttachmentInjection(
  files: AgentFileAttachment[],
  totalBudget = MAX_TOTAL_ATTACHMENT_INJECT_CHARS,
): string {
  const ready = files.filter(
    (file) => file.status === "ready" && file.content.length > 0 && !isAiDesignFile(file.name),
  );
  if (ready.length === 0) return "";
  const budget = Math.min(
    MAX_TOTAL_ATTACHMENT_INJECT_CHARS,
    Math.max(2_000, Math.floor(totalBudget)),
  );
  const perFile = Math.min(
    MAX_ATTACHMENT_INJECT_CHARS,
    Math.max(1, Math.floor(budget / ready.length)),
  );
  const blocks: string[] = [];
  for (const file of ready) {
    const total = file.content.length;
    const limit = Math.min(perFile, total);
    const content = file.content.slice(0, limit);
    const meta: string[] = [file.kind];
    if (typeof file.pages === "number") meta.push(`${file.pages} pages`);
    if (file.truncated === true) meta.push("source truncated");
    const notes: string[] = [];
    if (total > limit) notes.push(`showing first ${limit} of ${total} characters`);
    if (file.truncated === true) notes.push("the original file is larger than the extracted text");
    const suffix = notes.length
      ? `\n\n[Attachment content truncated: ${notes.join("; ")}. Use read_file with path "@attached/${file.name}" and startLine/endLine to read the rest if needed.]`
      : "";
    blocks.push(
      `--- File: ${file.name} (${meta.join(", ")}) ---\n${content}${suffix}\n--- End of file: ${file.name} ---`,
    );
  }
  return [
    ATTACHMENT_BLOCK_START,
    "The user attached the following files. Their contents are provided below; do not call read_file unless you need a truncated remainder or another workspace file.",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}

function designAttachment(tabId: string): AgentFileAttachment | undefined {
  return filesForTab(tabId).find(
    (file) => isAiDesignFile(file.name) && !file.mention && file.status === "ready",
  );
}

/** 当前标签是否有需要异步读取的 design.md 来源（文档目录或附加的同名文件）。 */
export function hasDesignSpecSource(tabId: string): boolean {
  return designAttachment(tabId) !== undefined || workspaceRootForTab(tabId) !== null;
}

/** 重新读取完整 design.md（优先附加的同名文件，其次当前文档同目录的伴生文件）。 */
export async function refreshDesignSpec(tabId: string): Promise<AgentDesignSpec | null> {
  const attached = designAttachment(tabId);
  if (attached) {
    const source = `@attached/${attached.name}`;
    const totalChars = attached.content.length;
    const spec: AgentDesignSpec = { content: attached.content, source, truncated: false, totalChars };
    designSpecCache.set(tabId, spec);
    designSpecUi[tabId] = {
      loaded: true,
      source: attached.name,
      truncated: false,
      injectedChars: totalChars,
      totalChars,
    };
    return spec;
  }
  const root = workspaceRootForTab(tabId);
  if (!root) {
    designSpecCache.delete(tabId);
    delete designSpecUi[tabId];
    return null;
  }
  try {
    const result = await window.sqraft.ai.readWorkspaceFile({
      root,
      path: AI_DESIGN_FILE_NAME,
      full: true,
    });
    if (!result.ok || typeof result.content !== "string") {
      designSpecCache.delete(tabId);
      delete designSpecUi[tabId];
      return null;
    }
    const content = result.content;
    const totalChars = content.length;
    const spec: AgentDesignSpec = {
      content,
      source: AI_DESIGN_FILE_NAME,
      truncated: result.truncated === true,
      totalChars,
    };
    designSpecCache.set(tabId, spec);
    designSpecUi[tabId] = {
      loaded: true,
      source: AI_DESIGN_FILE_NAME,
      truncated: spec.truncated,
      injectedChars: totalChars,
      totalChars,
    };
    return spec;
  } catch {
    designSpecCache.delete(tabId);
    delete designSpecUi[tabId];
    return null;
  }
}

/** 请求组装时记录本次实际注入的 design.md 字符数与是否因模型上下文不足而截断。 */
export function updateDesignSpecInjection(
  tabId: string,
  state: { truncated: boolean; injectedChars: number; totalChars: number },
): void {
  const current = designSpecUi[tabId];
  if (!current) return;
  designSpecUi[tabId] = { ...current, ...state };
}

export function cachedDesignSpec(tabId: string): AgentDesignSpec | null {
  return designSpecCache.get(tabId) ?? null;
}

export function clearDesignSpec(tabId: string): void {
  designSpecCache.delete(tabId);
  delete designSpecUi[tabId];
}

async function parseAttachmentPlaceholder(
  tabId: string,
  file: File,
  id: string,
  kind: AiAttachmentKind,
  onFailed?: (id: string) => void,
): Promise<void> {
  const placeholder = filesForTab(tabId).find((item) => item.id === id);
  if (!placeholder) return;
  try {
    let ready: AgentFileAttachment;
    if (kind === "text") {
      if (!hasAiTextExtension(file.name)) throw new AttachmentUiError("unsupported");
      let content: string;
      try {
        content = await file.text();
      } catch {
        throw new AttachmentUiError("unreadable");
      }
      ready = { ...placeholder, content, status: "ready", truncated: false, injected: false };
    } else {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        throw new AttachmentUiError("unreadable");
      }
      const result = await window.sqraft.ai.extractAttachment({ name: file.name, bytes });
      if (!result.ok || typeof result.content !== "string") {
        throw new AttachmentUiError(result.code ?? "unreadable");
      }
      ready = {
        ...placeholder,
        content: result.content,
        status: "ready",
        pages: result.pages,
        truncated: result.truncated === true,
        injected: false,
      };
    }
    const latest = filesForTab(tabId);
    const index = latest.findIndex((item) => item.id === id);
    if (index < 0) return;
    const next = [...latest];
    next[index] = ready;
    attachedFilesMap[tabId] = next;
    if (isAiDesignFile(file.name)) await refreshDesignSpec(tabId);
  } catch (error) {
    const latest = filesForTab(tabId);
    const index = latest.findIndex((item) => item.id === id);
    if (index >= 0) {
      const next = latest.filter((item) => item.id !== id);
      if (next.length === 0) delete attachedFilesMap[tabId];
      else attachedFilesMap[tabId] = next;
    }
    const code = error instanceof AttachmentUiError ? error.code : "unreadable";
    showToast(attachmentErrorMessage(code), "error");
    if (index >= 0) onFailed?.(id);
  }
}

export interface AttachAgentFilesOptions {
  /** 占位创建后同步回调（contenteditable 输入框据此在光标处插入原子文件 chip） */
  onPlaceholder?: (file: AgentFileAttachment) => void;
  /** 解析失败且占位被移除后回调（移除对应内联 chip） */
  onFailed?: (id: string) => void;
}

/** 添加文本 / Word / PPT / PDF 附件：先放解析中占位，解析完成后更新；失败移除并 toast。 */
export async function attachAgentFiles(
  tabId: string,
  files: File[],
  options: AttachAgentFilesOptions = {},
): Promise<void> {
  if (files.length === 0) return;
  const tasks: Array<{ file: File; id: string; kind: AiAttachmentKind }> = [];
  for (const file of files) {
    const kind = aiAttachmentKindOf(file.name);
    if (!kind) {
      if (isAiLegacyOfficeFile(file.name)) showToast(t("ai.input.legacyOfficeUnsupported"), "error");
      else showToast(t("ai.input.fileUnsupported"), "error");
      continue;
    }
    if (kind === "text") {
      if (file.size > MAX_AI_FILE_BYTES) {
        showToast(t("ai.input.fileTooLarge"), "error");
        continue;
      }
    } else if (file.size > MAX_AI_DOCUMENT_BYTES) {
      showToast(t("ai.input.attachmentTooLarge"), "error");
      continue;
    }
    const current = [...filesForTab(tabId)];
    // 只替换当前草稿里的同名待发送附件；已入队 / 已注入的同名历史保留，供队列执行与 read_file 使用。
    const existingIndex = current.findIndex(
      (entry) => entry.name === file.name && !entry.injected && !entry.queuedFor,
    );
    if (existingIndex < 0 && draftAttachmentCount(current) >= MAX_ATTACHED_FILES) {
      showToast(t("ai.input.fileCountLimit", { max: MAX_ATTACHED_FILES }), "error");
      break;
    }
    if (existingIndex >= 0) current.splice(existingIndex, 1);
    fileSeq += 1;
    const id = `file_${Date.now()}_${fileSeq}`;
    const placeholder: AgentFileAttachment = {
      id,
      name: file.name,
      size: file.size,
      content: "",
      kind,
      status: "parsing",
      injected: false,
    };
    current.push(placeholder);
    attachedFilesMap[tabId] = current;
    markParsing(tabId, id);
    options.onPlaceholder?.(placeholder);
    tasks.push({ file, id, kind });
  }
  if (tasks.length === 0) return;
  await Promise.all(
    tasks.map((task) =>
      parseAttachmentPlaceholder(tabId, task.file, task.id, task.kind, options.onFailed).finally(() =>
        unmarkParsing(tabId, task.id),
      ),
    ),
  );
}

/** 工作区附件添加结果：失败时调用方回滚本次插入的 token；用户已取消 / 会话已切换则不回滚也不提示。 */
export type WorkspaceAttachOutcome =
  | { ok: true }
  | { ok: false; cancelled: boolean; code?: AiAttachmentErrorCode };

export interface WorkspaceAttachOptions {
  /** 读取 / 解析完成后判断对应 `@` token 是否已被删掉或会话已切换，是则放弃添加且不提示 */
  isCancelled?: () => boolean;
}

/** `@` 选中工作区文件前的同步校验：大小 / 已有 mention 同路径 / 8 个文件名额；不通过只 toast 不插文本。 */
export function validateWorkspaceAttachment(
  tabId: string,
  entry: { path: string; kind: AiAttachmentKind; size: number },
): boolean {
  if (entry.kind === "text") {
    if (entry.size > MAX_AI_FILE_BYTES) {
      showToast(t("ai.input.fileTooLarge"), "error");
      return false;
    }
  } else if (entry.size > MAX_AI_DOCUMENT_BYTES) {
    showToast(t("ai.input.attachmentTooLarge"), "error");
    return false;
  }
  const current = filesForTab(tabId);
  // 只在当前草稿的待发送附件里查同名；已入队 / 已注入的同名文件允许再次引用到下一份草稿。
  const existing = current.find(
    (item) => item.name === entry.path && !item.injected && !item.queuedFor,
  );
  // 同一工作区相对路径只允许一个 mention 引用（候选列表已过滤，这里防快速重复选择 / 状态未刷新的竞态）。
  if (existing?.mention) return false;
  if (!existing && draftAttachmentCount(current) >= MAX_ATTACHED_FILES) {
    showToast(t("ai.input.fileCountLimit", { max: MAX_ATTACHED_FILES }), "error");
    return false;
  }
  return true;
}

/**
 * 把 `@` 选中的工作区文本 / 文档加入附件（先占位 parsing，主进程读取并解析后填充；失败移除占位并按错误码 toast）。
 * 当前草稿同一相对路径已有 mention 附件时幂等返回成功、不重复读取；手动选择的同名待发送附件被替换为 mention 附件；
 * 已入队 / 已注入的同名历史不替换，追加为新的待发送条目。不把根目录 design.md 当作设计规范来源（自动规范仍独立生效）。
 */
export async function attachWorkspaceFile(
  tabId: string,
  root: string,
  entry: { path: string; kind: AiAttachmentKind; size: number },
  options: WorkspaceAttachOptions = {},
): Promise<WorkspaceAttachOutcome> {
  const current = [...filesForTab(tabId)];
  // 只处理当前草稿里的同名待发送附件；已入队 / 已注入的同名条目保留，追加新的待发送条目。
  const existingIndex = current.findIndex(
    (item) => item.name === entry.path && !item.injected && !item.queuedFor,
  );
  if (existingIndex >= 0 && current[existingIndex]!.mention) return { ok: true };
  if (existingIndex >= 0) current.splice(existingIndex, 1);
  fileSeq += 1;
  const id = `file_${Date.now()}_${fileSeq}`;
  current.push({
    id,
    name: entry.path,
    size: entry.size,
    content: "",
    kind: entry.kind,
    status: "parsing",
    injected: false,
    mention: true,
  });
  attachedFilesMap[tabId] = current;
  markParsing(tabId, id);
  try {
    const result = await window.sqraft.ai.readWorkspaceAttachment({ root, path: entry.path });
    if (options.isCancelled?.()) {
      const latest = filesForTab(tabId).filter((item) => item.id !== id);
      if (latest.length === 0) delete attachedFilesMap[tabId];
      else attachedFilesMap[tabId] = latest;
      return { ok: false, cancelled: true };
    }
    if (!result.ok || typeof result.content !== "string") {
      throw new AttachmentUiError(result.code ?? "unreadable");
    }
    const latest = filesForTab(tabId);
    const index = latest.findIndex((item) => item.id === id);
    if (index < 0) return { ok: false, cancelled: true };
    const next = [...latest];
    next[index] = {
      ...next[index]!,
      content: result.content,
      status: "ready",
      pages: result.pages,
      truncated: result.truncated === true,
      injected: false,
    };
    attachedFilesMap[tabId] = next;
    return { ok: true };
  } catch (error) {
    const cancelled = options.isCancelled?.() === true;
    const latest = filesForTab(tabId);
    const index = latest.findIndex((item) => item.id === id);
    if (index >= 0) {
      const next = latest.filter((item) => item.id !== id);
      if (next.length === 0) delete attachedFilesMap[tabId];
      else attachedFilesMap[tabId] = next;
    }
    if (cancelled) return { ok: false, cancelled: true };
    const code = error instanceof AttachmentUiError ? error.code : "unreadable";
    showToast(workspaceAttachmentErrorMessage(entry.kind, code), "error");
    return { ok: false, cancelled: false, code };
  } finally {
    unmarkParsing(tabId, id);
  }
}

/** 撤销 / 重做时恢复该标签的附件列表（只用于输入框内部历史栈）。 */
export function restoreAttachmentStateForTab(tabId: string, files: readonly AgentFileAttachment[]): void {
  if (files.length === 0) delete attachedFilesMap[tabId];
  else attachedFilesMap[tabId] = files.map((file) => ({ ...file }));
  const parsing = files.filter((file) => file.status === "parsing").map((file) => file.id);
  if (parsing.length === 0) delete attachmentParsingMap[tabId];
  else attachmentParsingMap[tabId] = parsing;
}

/** 同一会话内粘贴文件 chip：已有同目标待发送附件时复用，否则按快照恢复成待发送附件。 */
export function restoreCopiedFileAttachment(
  tabId: string,
  snapshot: AgentFileAttachment,
): AgentFileAttachment | null {
  const current = filesForTab(tabId);
  const existing = current.find(
    (file) => file.name === snapshot.name && !file.injected && !file.queuedFor,
  );
  if (existing) return existing;
  if (draftAttachmentCount(current) >= MAX_ATTACHED_FILES) {
    showToast(t("ai.input.fileCountLimit", { max: MAX_ATTACHED_FILES }), "error");
    return null;
  }
  fileSeq += 1;
  const copy: AgentFileAttachment = {
    ...snapshot,
    id: `file_${Date.now()}_${fileSeq}`,
    injected: false,
    queuedFor: undefined,
  };
  attachedFilesMap[tabId] = [...current, copy];
  return copy;
}

export function removeAgentFile(tabId: string, id: string): void {
  const current = filesForTab(tabId);
  const removed = current.find((file) => file.id === id);
  if (!removed) return;
  const next = current.filter((file) => file.id !== id);
  if (next.length === 0) delete attachedFilesMap[tabId];
  else attachedFilesMap[tabId] = next;
  if (removed.status === "parsing") unmarkParsing(tabId, removed.id);
  if (isAiDesignFile(removed.name)) void refreshDesignSpec(tabId);
}

export function clearAgentFiles(tabId: string): void {
  delete attachedFilesMap[tabId];
  delete attachmentParsingMap[tabId];
  clearDesignSpec(tabId);
}

function syncAttachedDesignContent(tabId: string, content: string): void {
  const current = filesForTab(tabId);
  const index = current.findIndex((file) => isAiDesignFile(file.name));
  if (index < 0) return;
  const next = [...current];
  next[index] = {
    ...next[index]!,
    content,
    size: new TextEncoder().encode(content).length,
  };
  attachedFilesMap[tabId] = next;
}

function sliceLines(
  content: string,
  startLineRaw: unknown,
  endLineRaw: unknown,
): { content: string; startLine: number; endLine: number; totalLines: number; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;
  const startLine =
    typeof startLineRaw === "number" && Number.isFinite(startLineRaw)
      ? Math.min(Math.max(1, Math.floor(startLineRaw)), totalLines)
      : 1;
  const requestedEnd =
    typeof endLineRaw === "number" && Number.isFinite(endLineRaw)
      ? Math.max(startLine, Math.floor(endLineRaw))
      : Math.min(totalLines, startLine + 499);
  const endLine = Math.min(requestedEnd, totalLines, startLine + 1999);
  return {
    content: lines.slice(startLine - 1, endLine).join("\n"),
    startLine,
    endLine,
    totalLines,
    truncated: endLine < totalLines || startLine > 1,
  };
}

async function runListFiles(session: TabSession): Promise<string> {
  const root = workspaceRootForTab(session.id) ?? workspaceRootOfPath(session.file.path);
  let files: string[] = [];
  if (root) {
    const result = await window.sqraft.ai.listWorkspaceFiles(root);
    if (result.ok) files = result.files;
  }
  return JSON.stringify({
    ok: true,
    hasWorkspace: Boolean(root),
    files,
    attached: filesForTab(session.id)
      .filter((file) => file.status === "ready" && !file.queuedFor)
      .map((file) => file.name),
  });
}

async function runReadFile(session: TabSession, args: Record<string, unknown>): Promise<string> {
  if (typeof args.path !== "string" || !args.path.trim()) throw new Error("read_file 需要 path 参数");
  const rawPath = args.path.trim();
  const attachedName = rawPath.startsWith("@attached/")
    ? rawPath.slice("@attached/".length)
    : rawPath.replace(/^\.\//, "");
  const sameName = filesForTab(session.id).filter((file) => file.name === attachedName);
  // 优先当前已注入（正在执行的这一轮消息），其次非队列项（草稿），最后才考虑未来队列的快照。
  const attached =
    sameName.find((file) => file.injected) ??
    sameName.find((file) => !file.queuedFor) ??
    sameName[0];
  if (attached) {
    if (attached.status !== "ready") throw new Error("附件仍在解析中，请稍后再试");
    const sliced = sliceLines(attached.content, args.startLine, args.endLine);
    return JSON.stringify({
      ok: true,
      path: `@attached/${attached.name}`,
      kind: attached.kind,
      pages: attached.pages,
      ...sliced,
    });
  }
  const root = workspaceRootForTab(session.id) ?? workspaceRootOfPath(session.file.path);
  if (!root) throw new Error("当前文档未保存，无法读取工作区文件；请先保存文档或附加文件");
  const input: AiWorkspaceReadInput = {
    root,
    path: rawPath,
    ...(typeof args.startLine === "number" ? { startLine: args.startLine } : {}),
    ...(typeof args.endLine === "number" ? { endLine: args.endLine } : {}),
  };
  const result = await window.sqraft.ai.readWorkspaceFile(input);
  if (!result.ok) throw new Error(result.error || "读取文件失败");
  return JSON.stringify({
    ok: true,
    path: result.path ?? rawPath,
    content: result.content ?? "",
    startLine: result.startLine ?? 1,
    endLine: result.endLine ?? 1,
    totalLines: result.totalLines ?? 1,
    truncated: result.truncated ?? false,
  });
}

async function runWriteFile(session: TabSession, args: Record<string, unknown>): Promise<string> {
  if (typeof args.path !== "string") throw new Error("write_file 需要 path 参数");
  const normalized = args.path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized.toLowerCase() !== AI_DESIGN_FILE_NAME) {
    throw new Error("write_file 只允许写当前文档同目录的 design.md");
  }
  if (typeof args.content !== "string") throw new Error("write_file 需要 content 参数");
  const root = workspaceRootForTab(session.id) ?? workspaceRootOfPath(session.file.path);
  if (!root) throw new Error("请先保存当前文档到本地，再生成 design.md");
  const result = await window.sqraft.ai.writeDesignSpec(root, args.content);
  if (!result.ok) throw new Error(result.error || "写入 design.md 失败");
  syncAttachedDesignContent(session.id, args.content);
  await refreshDesignSpec(session.id);
  return JSON.stringify({ ok: true, path: AI_DESIGN_FILE_NAME, bytes: result.bytes ?? 0 });
}

/** 内置 Agent 专用文件工具入口；由 mcp-host 的 builtInRunner 调用。 */
export async function runAgentFileTool(
  session: TabSession,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  assertFileToolArgs(name, args);
  if (name === "list_files") return runListFiles(session);
  if (name === "read_file") return runReadFile(session, args);
  if (name === "write_file") return runWriteFile(session, args);
  throw new Error(`未知文件工具: ${name}`);
}
