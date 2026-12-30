/**
 * Agent 输入附件：把图片文件（附件按钮 / 拖入 / 粘贴 / 剪贴板读取）预处理并挂到当前标签草稿。
 * 同时供 AgentPanel 与全局「粘贴」命令复用，避免 ⌘V 被菜单命令截走时只粘进文件名。
 */
import type { AgentImageAttachment } from "./agent";
import { conversationMap, conversationSupportsVision } from "./agent";
import { MAX_AGENT_IMAGES, isAcceptedAgentImage, processAgentImage } from "./agent-images";
import { workspaceAttachmentErrorMessage, type WorkspaceAttachOutcome } from "./agent-files";
import { sniffMime } from "./assets";
import { MAX_AI_DOCUMENT_BYTES, aiAttachmentKindOf, isAiLegacyOfficeFile } from "../shared/ai-files";
import { activeSession } from "./sessions";
import { t } from "./i18n";
import { showToast } from "./toast";
import { logWarn } from "./log";

function normalizeBytes(input: unknown): Uint8Array | null {
  if (!input) return null;
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (Array.isArray(input)) return Uint8Array.from(input as number[]);
  return null;
}

export interface AgentInputFileGroups {
  images: File[];
  textFiles: File[];
  documentFiles: File[];
  legacyOffice: File[];
  unsupported: File[];
}

/** 把附件按钮 / 拖入的文件拆成图片、文本、Word/PPT/PDF、旧版 Office 与不支持几类。 */
export function classifyAgentInputFiles(files: File[]): AgentInputFileGroups {
  const images: File[] = [];
  const textFiles: File[] = [];
  const documentFiles: File[] = [];
  const legacyOffice: File[] = [];
  const unsupported: File[] = [];
  for (const file of files) {
    if (isAcceptedAgentImage(file)) {
      images.push(file);
      continue;
    }
    const kind = aiAttachmentKindOf(file.name);
    if (kind === "text") textFiles.push(file);
    else if (kind) documentFiles.push(file);
    else if (isAiLegacyOfficeFile(file.name)) legacyOffice.push(file);
    else unsupported.push(file);
  }
  return { images, textFiles, documentFiles, legacyOffice, unsupported };
}

let attachmentSeq = 0;

/** 预生成图片附件 id（`@` token 需要提前绑定图片 id 以便双向删除）。 */
export function newAgentImageId(): string {
  attachmentSeq += 1;
  return `att_${Date.now()}_${attachmentSeq}`;
}

export interface AddAgentImageOptions {
  /** 仅单图时使用：指定图片附件 id（`@` token 提前绑定） */
  id?: string;
  /** 图片处理完成后判断对应 `@` token 是否已被删掉，是则放弃添加 */
  isCancelled?: () => boolean;
}

export interface AgentImageAddResult {
  ok: boolean;
  cancelled: boolean;
  added: number;
}

export async function addAgentImageFiles(
  tabId: string,
  files: File[],
  options: AddAgentImageOptions = {},
): Promise<AgentImageAddResult> {
  const c = conversationMap[tabId];
  if (!c) return { ok: false, cancelled: true, added: 0 };
  const images = files.filter(isAcceptedAgentImage);
  if (images.length === 0) {
    if (files.length > 0) showToast(t("ai.input.unsupported"), "error");
    return { ok: false, cancelled: false, added: 0 };
  }
  if (!conversationSupportsVision(c)) {
    showToast(t("ai.input.visionOnly"), "error");
    return { ok: false, cancelled: false, added: 0 };
  }
  const room = MAX_AGENT_IMAGES - c.attachments.length;
  if (room <= 0) {
    showToast(t("ai.input.tooMany", { max: MAX_AGENT_IMAGES }), "error");
    return { ok: false, cancelled: false, added: 0 };
  }
  const accepted = images.slice(0, room);
  if (images.length > room) showToast(t("ai.input.tooMany", { max: MAX_AGENT_IMAGES }), "error");
  let added = 0;
  let failed = false;
  for (let index = 0; index < accepted.length; index += 1) {
    const file = accepted[index]!;
    try {
      const processed = await processAgentImage(file);
      if (conversationMap[tabId] !== c) return { ok: false, cancelled: true, added };
      if (options.isCancelled?.()) return { ok: false, cancelled: true, added };
      const attachment: AgentImageAttachment = {
        id: options.id && index === 0 ? options.id : newAgentImageId(),
        dataUrl: processed.dataUrl,
        mime: processed.mime,
        name: file.name || t("ai.input.image"),
        width: processed.width,
        height: processed.height,
      };
      c.attachments.push(attachment);
      added += 1;
    } catch {
      failed = true;
      showToast(t("ai.input.unreadable"), "error");
    }
  }
  return { ok: added > 0 && !failed, cancelled: false, added };
}

/** `@` 选中工作区图片前的同步校验：视觉能力 / 4 张上限 / 原始文件 ≤ 20MB；不通过只 toast 不插文本。 */
export function validateWorkspaceImage(tabId: string, size: number): boolean {
  const c = conversationMap[tabId];
  if (!c) return false;
  if (!conversationSupportsVision(c)) {
    showToast(t("ai.input.visionOnly"), "error");
    return false;
  }
  if (MAX_AGENT_IMAGES - c.attachments.length <= 0) {
    showToast(t("ai.input.tooMany", { max: MAX_AGENT_IMAGES }), "error");
    return false;
  }
  if (size > MAX_AI_DOCUMENT_BYTES) {
    showToast(t("ai.input.imageTooLarge"), "error");
    return false;
  }
  return true;
}

/** `@` 选中的工作区图片：主进程返回原始字节 → 复用现有图片预处理与视觉校验管线。 */
export async function attachWorkspaceImage(
  tabId: string,
  root: string,
  entry: { path: string; size: number },
  options: AddAgentImageOptions = {},
): Promise<WorkspaceAttachOutcome> {
  let result;
  try {
    result = await window.sqraft.ai.readWorkspaceAttachment({ root, path: entry.path });
  } catch {
    if (options.isCancelled?.()) return { ok: false, cancelled: true };
    showToast(t("ai.input.unreadable"), "error");
    return { ok: false, cancelled: false, code: "unreadable" };
  }
  if (options.isCancelled?.()) return { ok: false, cancelled: true };
  if (!result.ok || !result.bytes) {
    showToast(workspaceAttachmentErrorMessage("image", result.code ?? "unreadable"), "error");
    return { ok: false, cancelled: false, code: result.code ?? "unreadable" };
  }
  const file = agentImageFileFromBytes(result.bytes, entry.path);
  if (!file) {
    if (options.isCancelled?.()) return { ok: false, cancelled: true };
    showToast(t("ai.input.unreadable"), "error");
    return { ok: false, cancelled: false, code: "unreadable" };
  }
  const outcome = await addAgentImageFiles(tabId, [file], options);
  if (outcome.cancelled) return { ok: false, cancelled: true };
  if (!outcome.ok || outcome.added === 0) return { ok: false, cancelled: false, code: "unreadable" };
  return { ok: true };
}

/** 同一会话内粘贴 @ 图片 chip 时恢复图片附件；已有同 id 直接复用。 */
export function restoreCopiedAgentImage(tabId: string, image: AgentImageAttachment): boolean {
  const c = conversationMap[tabId];
  if (!c) return false;
  if (c.attachments.some((item) => item.id === image.id)) return true;
  if (!conversationSupportsVision(c)) return false;
  if (MAX_AGENT_IMAGES - c.attachments.length <= 0) return false;
  c.attachments.push({ ...image });
  return true;
}

/** 剪贴板字节（主进程按 magic bytes 返回 PNG/JPEG/WebP/GIF）→ File；认不出返回 null。 */
export function agentImageFileFromBytes(input: Uint8Array, name: string): File | null {
  const bytes = normalizeBytes(input);
  if (!bytes) return null;
  const mime = sniffMime(bytes);
  if (!mime || !mime.startsWith("image/")) return null;
  return new File([bytes as unknown as BlobPart], name, { type: mime });
}

/**
 * 全局「粘贴」命令在 Agent 输入框里的图片分支：
 * 剪贴板有图片（截图位图、Preview/Safari 复制、Finder 复制的图片文件）就挂成附件并返回 true；
 * 纯文字剪贴板返回 false，由调用方继续按文本粘贴。
 */
export async function pasteAgentImageFromClipboard(): Promise<boolean> {
  const session = activeSession();
  if (session.kind !== "doc" || !conversationMap[session.id]) return false;
  let raw: unknown = null;
  try {
    raw = await window.sqraft.app.readClipboardImage();
  } catch (error) {
    logWarn("agent image paste: clipboard read failed", { error: error instanceof Error ? error.message : String(error) });
    raw = null;
  }
  const bytes = normalizeBytes(raw);
  if (!bytes || bytes.length === 0) return false;
  const file = agentImageFileFromBytes(bytes, t("ai.input.image"));
  if (!file) {
    logWarn("agent image paste: unrecognized image bytes", { bytes: bytes.length });
    return false;
  }
  await addAgentImageFiles(session.id, [file]);
  return true;
}
