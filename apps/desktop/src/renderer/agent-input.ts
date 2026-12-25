/**
 * Agent 输入附件：把图片文件（附件按钮 / 拖入 / 粘贴 / 剪贴板读取）预处理并挂到当前标签草稿。
 * 同时供 AgentPanel 与全局「粘贴」命令复用，避免 ⌘V 被菜单命令截走时只粘进文件名。
 */
import type { AgentImageAttachment } from "./agent";
import { conversationMap, conversationSupportsVision } from "./agent";
import { MAX_AGENT_IMAGES, isAcceptedAgentImage, processAgentImage } from "./agent-images";
import { sniffMime } from "./assets";
import { aiAttachmentKindOf, isAiLegacyOfficeFile } from "../shared/ai-files";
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

export async function addAgentImageFiles(tabId: string, files: File[]): Promise<void> {
  const c = conversationMap[tabId];
  if (!c) return;
  const images = files.filter(isAcceptedAgentImage);
  if (images.length === 0) {
    if (files.length > 0) showToast(t("ai.input.unsupported"), "error");
    return;
  }
  if (!conversationSupportsVision(c)) {
    showToast(t("ai.input.visionOnly"), "error");
    return;
  }
  const room = MAX_AGENT_IMAGES - c.attachments.length;
  if (room <= 0) {
    showToast(t("ai.input.tooMany", { max: MAX_AGENT_IMAGES }), "error");
    return;
  }
  const accepted = images.slice(0, room);
  if (images.length > room) showToast(t("ai.input.tooMany", { max: MAX_AGENT_IMAGES }), "error");
  for (const file of accepted) {
    try {
      const processed = await processAgentImage(file);
      if (conversationMap[tabId] !== c) return;
      attachmentSeq += 1;
      const attachment: AgentImageAttachment = {
        id: `att_${Date.now()}_${attachmentSeq}`,
        dataUrl: processed.dataUrl,
        mime: processed.mime,
        name: file.name || t("ai.input.image"),
        width: processed.width,
        height: processed.height,
      };
      c.attachments.push(attachment);
    } catch {
      showToast(t("ai.input.unreadable"), "error");
    }
  }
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
