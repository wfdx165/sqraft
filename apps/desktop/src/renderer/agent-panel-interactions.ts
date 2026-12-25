/** Agent 面板交互的纯逻辑：粘贴内容分类与输入区行为，便于独立测试。 */

export interface AgentPasteInput {
  /** clipboardData.types */
  types: string[];
  /** 从 clipboardData.items / files 里筛出的图片文件 */
  imageFiles: File[];
  /** clipboardData.files 的总数（包含非图片文件） */
  fileCount: number;
  /** clipboardData.getData("text/plain") */
  text: string;
}

export type AgentPasteKind =
  | { kind: "images"; files: File[] }
  | { kind: "clipboard-file" }
  | { kind: "text" };

/**
 * 粘贴分类：
 * - 有图片文件项：直接作为附件；
 * - 带 Files（Finder / 资源管理器复制文件）：交给主进程按文件格式读取；
 * - 其余（纯文本 / HTML）：不劫持，交给 textarea 原生粘贴。
 */
export function classifyAgentPaste(input: AgentPasteInput): AgentPasteKind {
  if (input.imageFiles.length > 0) return { kind: "images", files: input.imageFiles };
  const hasFiles = input.types.includes("Files") || input.fileCount > 0;
  if (hasFiles) return { kind: "clipboard-file" };
  return { kind: "text" };
}
