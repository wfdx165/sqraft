/**
 * 单文件导出（PNG / SVG / PPTX）的主进程落盘逻辑：
 * 弹保存框 → 补扩展名 → 原子写 → 返回 ok / canceled / error。
 * 纯逻辑通过依赖注入，便于单测取消、补扩展名与写入失败。
 */
import { basename } from "node:path";
import type { SaveAsResult } from "../shared/ipc";

export type ExportFileFormat = "png" | "svg" | "pptx";

/** 只认已知格式，其余（含非法值）退回 png，保持旧行为。 */
export function normalizeExportFormat(value: unknown): ExportFileFormat {
  return value === "svg" ? "svg" : value === "pptx" ? "pptx" : "png";
}

/** PPTX 用户没写扩展名时自动补 `.pptx`；PNG / SVG 保持旧行为（由系统保存框处理）。 */
export function ensureExportExtension(filePath: string, format: ExportFileFormat): string {
  if (format === "pptx" && !/\.pptx$/i.test(filePath)) return `${filePath}.pptx`;
  return filePath;
}

export interface ExportFileRequestLike {
  suggestedName: string;
  bytes: Uint8Array;
  format?: unknown;
}

export interface ExportFileDeps {
  /** 返回选中的路径；取消返回 null */
  pick(suggestedName: string, format: ExportFileFormat): Promise<string | null>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  messageOf(error: unknown): string;
  formatError(detail: string): string;
  onOk(path: string, bytes: number): void;
  onError(path: string, detail: string): void;
}

export async function performExportFile(
  request: ExportFileRequestLike,
  deps: ExportFileDeps,
): Promise<SaveAsResult> {
  const format = normalizeExportFormat(request.format);
  const suggestedName = typeof request.suggestedName === "string" ? request.suggestedName : "";
  const picked = await deps.pick(suggestedName, format);
  if (picked === null) return { status: "canceled" };
  const path = ensureExportExtension(picked, format);
  try {
    await deps.write(path, request.bytes);
    deps.onOk(path, request.bytes?.length ?? 0);
    return { status: "ok", path, name: basename(path), mtimeMs: 0 };
  } catch (error) {
    const detail = deps.messageOf(error);
    deps.onError(path, detail);
    return { status: "error", message: deps.formatError(detail) };
  }
}
