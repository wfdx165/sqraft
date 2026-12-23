/**
 * 内置 Agent 的工作区文件访问（纯 Node，不依赖 electron，便于单测）。
 *
 * 工作区根 = 当前文档所在目录。只允许 UTF-8 文本白名单文件、单文件 ≤ 1MB；
 * 路径只接受工作区相对路径，解析符号链接后仍必须落在根目录内；
 * 写入固定为根目录下的 design.md，使用原子写。
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  AI_DESIGN_FILE_NAME,
  MAX_AI_FILE_BYTES,
  hasAiTextExtension,
} from "../../shared/ai-files";
import type {
  AiWorkspaceListResult,
  AiWorkspaceReadResult,
  AiWorkspaceWriteResult,
} from "../../shared/ipc";
import { writeFileAtomic } from "../files";

export const MAX_LIST_FILES = 200;
export const MAX_LIST_DEPTH = 4;
export const MAX_LINES_PER_READ = 2000;
export const DEFAULT_READ_LINES = 500;

const IGNORED_DIRS = new Set([".git", "node_modules", "out", "dist", "release"]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** 校验并规范化工作区根目录；不是绝对目录 / 不存在返回 null。 */
export async function prepareWorkspaceRoot(raw: unknown): Promise<string | null> {
  if (typeof raw !== "string" || !raw.trim() || !isAbsolute(raw)) return null;
  try {
    const real = await realpath(resolve(raw));
    const info = await stat(real);
    return info.isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** 工作区相对路径 → 绝对路径；拒绝绝对路径、盘符、NUL 与目录穿越。 */
export function resolveWorkspaceRelative(root: string, rawPath: unknown): string | null {
  if (typeof rawPath !== "string") return null;
  const text = rawPath.trim().replace(/\\/g, "/");
  if (!text || text.includes("\0") || isAbsolute(text) || /^[A-Za-z]:/.test(text)) return null;
  const target = resolve(root, text);
  return inside(root, target) ? target : null;
}

function sliceLines(
  content: string,
  startLineRaw: unknown,
  endLineRaw: unknown,
  full = false,
): { content: string; startLine: number; endLine: number; totalLines: number; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;
  if (full) {
    return { content, startLine: 1, endLine: totalLines, totalLines, truncated: false };
  }
  const startLine =
    typeof startLineRaw === "number" && Number.isFinite(startLineRaw)
      ? Math.min(Math.max(1, Math.floor(startLineRaw)), totalLines)
      : 1;
  const requestedEnd =
    typeof endLineRaw === "number" && Number.isFinite(endLineRaw)
      ? Math.max(startLine, Math.floor(endLineRaw))
      : Math.min(totalLines, startLine + DEFAULT_READ_LINES - 1);
  const endLine = Math.min(requestedEnd, totalLines, startLine + MAX_LINES_PER_READ - 1);
  return {
    content: lines.slice(startLine - 1, endLine).join("\n"),
    startLine,
    endLine,
    totalLines,
    truncated: endLine < totalLines || startLine > 1,
  };
}

export async function readWorkspaceTextFile(
  root: string,
  rawPath: unknown,
  options: { startLine?: unknown; endLine?: unknown; full?: unknown } = {},
): Promise<AiWorkspaceReadResult> {
  const target = resolveWorkspaceRelative(root, rawPath);
  if (!target) return { ok: false, error: "路径不在工作区内或格式不合法" };
  try {
    const real = await realpath(target);
    if (!inside(root, real)) return { ok: false, error: "路径不在工作区内" };
    const info = await stat(real);
    if (!info.isFile()) return { ok: false, error: "目标不是文件" };
    if (!hasAiTextExtension(basename(real))) return { ok: false, error: "不支持的文件类型（仅文本文件）" };
    if (info.size > MAX_AI_FILE_BYTES) return { ok: false, error: "文件超过 1MB 上限" };
    const bytes = await readFile(real);
    if (bytes.length > MAX_AI_FILE_BYTES) return { ok: false, error: "文件超过 1MB 上限" };
    if (bytes.includes(0)) return { ok: false, error: "不支持二进制文件" };
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, error: "文件不是有效的 UTF-8 文本" };
    }
    const sliced = sliceLines(content, options.startLine, options.endLine, options.full === true);
    return {
      ok: true,
      path: relative(root, real).split(sep).join("/"),
      ...sliced,
      mtimeMs: Math.round(info.mtimeMs),
      bytes: bytes.length,
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return { ok: false, error: code === "ENOENT" ? "文件不存在" : errorMessage(error) };
  }
}

export async function listWorkspaceTextFiles(root: string): Promise<AiWorkspaceListResult> {
  const files: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_LIST_DEPTH || files.length >= MAX_LIST_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_LIST_FILES) return;
      if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && hasAiTextExtension(entry.name)) {
        files.push(relative(root, full).split(sep).join("/"));
      }
    }
  }
  await walk(root, 0);
  return { ok: true, files };
}

export async function writeWorkspaceDesignFile(
  root: string,
  content: unknown,
): Promise<AiWorkspaceWriteResult> {
  if (typeof content !== "string") return { ok: false, error: "写入内容必须是文本" };
  const bytes = new TextEncoder().encode(content);
  if (bytes.length > MAX_AI_FILE_BYTES) return { ok: false, error: "文件超过 1MB 上限" };
  const target = resolve(root, AI_DESIGN_FILE_NAME);
  try {
    try {
      const real = await realpath(target);
      if (!inside(root, real)) return { ok: false, error: "路径不在工作区内" };
      const info = await stat(real);
      if (!info.isFile()) return { ok: false, error: "design.md 目标不是文件" };
      if (info.size > MAX_AI_FILE_BYTES) return { ok: false, error: "现有 design.md 超过 1MB 上限" };
      // 写前先读取现有最新内容；读不出来（权限等）就不覆盖
      await readFile(real);
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
    await writeFileAtomic(target, bytes);
    const info = await stat(target);
    return {
      ok: true,
      path: AI_DESIGN_FILE_NAME,
      bytes: bytes.length,
      mtimeMs: Math.round(info.mtimeMs),
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
