/** 内置 Agent 的本地文件规则（主进程与渲染层共用）。 */
export const AI_DESIGN_FILE_NAME = "design.md";
export const MAX_AI_FILE_BYTES = 1024 * 1024;
export const MAX_AI_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_AI_DOCUMENT_PAGES = 200;
export const MAX_AI_EXTRACTED_CHARS = 1024 * 1024;

export const AI_TEXT_EXTENSIONS = [
  ".md",
  ".mdx",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".vue",
  ".py",
  ".sh",
] as const;

export const AI_DOCUMENT_EXTENSIONS = [".pdf", ".docx", ".pptx"] as const;
export const AI_LEGACY_OFFICE_EXTENSIONS = [".doc", ".ppt"] as const;
export const AI_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"] as const;

/** `@` 引用工作区文件的候选上限与递归深度（与 list_files 的 4 层 / 200 个分开） */
export const AI_MENTION_MAX_FILES = 500;
export const AI_MENTION_MAX_DEPTH = 6;

export type AiAttachmentKind = "text" | "pdf" | "docx" | "pptx";
/** 工作区 `@` 候选类型：图片 + 现有附件类型 */
export type AiAttachmentEntryKind = AiAttachmentKind | "image";
export const AI_ATTACHMENT_ERROR_CODES = [
  "unsupported",
  "too_large",
  "legacy_office",
  "corrupt",
  "encrypted",
  "scanned",
  "empty",
  "zip_too_large",
  "timeout",
  "unreadable",
] as const;
export type AiAttachmentErrorCode = (typeof AI_ATTACHMENT_ERROR_CODES)[number];

export const AI_TEXT_ACCEPT = AI_TEXT_EXTENSIONS.join(",");
export const AI_DOCUMENT_ACCEPT = AI_DOCUMENT_EXTENSIONS.join(",");

function hasExtension(name: string, extensions: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext));
}

export function hasAiTextExtension(name: string): boolean {
  return hasExtension(name, AI_TEXT_EXTENSIONS);
}

export function hasAiDocumentExtension(name: string): boolean {
  return hasExtension(name, AI_DOCUMENT_EXTENSIONS);
}

export function isAiLegacyOfficeFile(name: string): boolean {
  return hasExtension(name, AI_LEGACY_OFFICE_EXTENSIONS);
}

export function hasAiImageExtension(name: string): boolean {
  return hasExtension(name, AI_IMAGE_EXTENSIONS);
}

export function aiAttachmentKindOf(name: string): AiAttachmentKind | null {
  const lower = name.trim().toLowerCase();
  if (hasExtension(lower, AI_TEXT_EXTENSIONS)) return "text";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pptx")) return "pptx";
  return null;
}

/** 工作区 `@` 候选类型：图片（按扩展名）+ 文本 / 文档 */
export function aiAttachmentEntryKindOf(name: string): AiAttachmentEntryKind | null {
  if (hasAiImageExtension(name)) return "image";
  return aiAttachmentKindOf(name);
}

export function isAiDesignFile(name: string): boolean {
  return name.trim().toLowerCase() === AI_DESIGN_FILE_NAME;
}
