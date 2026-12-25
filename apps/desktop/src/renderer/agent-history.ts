/**
 * Agent 请求历史里的附件区块压缩（纯函数，便于单测）。
 *
 * 附件内容在首次发送时自动注入 user 消息；历史积累过多时，把旧附件正文替换为
 * 文件元数据 + `read_file` 提示，既释放上下文，又让模型知道如何补读。
 */
import type { AiChatMessage } from "../shared/ipc";

export const ATTACHMENT_BLOCK_START = "=== Attached files (automatically included in this message) ===";
const FILE_HEADER_RE = /^--- File: (.+?) \((.*?)\) ---$/gm;
const COMPACTED_PREFIX = "[Earlier attachment content compacted";

export interface CompactedContent {
  content: AiChatMessage["content"];
  changed: boolean;
}

function compactText(text: string): { text: string; changed: boolean } {
  const markerIndex = text.indexOf(ATTACHMENT_BLOCK_START);
  if (markerIndex < 0) return { text, changed: false };
  const tail = text.slice(markerIndex);
  const files: string[] = [];
  FILE_HEADER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FILE_HEADER_RE.exec(tail)) !== null) {
    files.push(`${match[1]} (${match[2]})`);
  }
  const list = files.length > 0 ? `: ${files.join(", ")}` : "";
  const placeholder = `${COMPACTED_PREFIX}${list}. Use read_file with path "@attached/<name>" if the content is still needed.]`;
  const before = text.slice(0, markerIndex).replace(/\s+$/, "");
  return { text: before ? `${before}\n\n${placeholder}` : placeholder, changed: true };
}

function containsAttachmentBlock(content: AiChatMessage["content"]): boolean {
  if (typeof content === "string") return content.includes(ATTACHMENT_BLOCK_START);
  if (Array.isArray(content)) {
    return content.some((part) => part.type === "text" && part.text.includes(ATTACHMENT_BLOCK_START));
  }
  return false;
}

/** 压缩一条历史消息里的附件区块；保留用户原文与图片内容。 */
export function compactHistoryMessageContent(content: AiChatMessage["content"]): CompactedContent {
  if (typeof content === "string") {
    const compacted = compactText(content);
    return { content: compacted.text, changed: compacted.changed };
  }
  if (!Array.isArray(content)) return { content, changed: false };
  let changed = false;
  const next = content.map((part) => {
    if (part.type !== "text" || !part.text.includes(ATTACHMENT_BLOCK_START)) return part;
    const compacted = compactText(part.text);
    if (!compacted.changed) return part;
    changed = true;
    return { ...part, text: compacted.text };
  });
  return { content: changed ? next : content, changed };
}

export function hasAttachmentBlock(content: AiChatMessage["content"]): boolean {
  return containsAttachmentBlock(content);
}
