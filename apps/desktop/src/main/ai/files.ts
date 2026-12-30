/** 内置 Agent 文件 IPC：只暴露工作区文本文件的读取 / 列举与 design.md 写入。 */
import { app, ipcMain } from "electron";
import { basename, join } from "node:path";
import { CHANNELS } from "../../shared/ipc";
import { MAX_AI_DOCUMENT_BYTES } from "../../shared/ai-files";
import { logApp } from "../mcp/log";
import { extractAttachmentInWorker } from "./attachment-service";
import { findPdfjsResourceDir } from "./pdfjs-resources";
import { isKnownWorkspaceRoot } from "../workspace-roots";
import {
  listWorkspaceAttachmentFiles,
  listWorkspaceTextFiles,
  prepareWorkspaceRoot,
  readWorkspaceAttachmentRaw,
  readWorkspaceTextFile,
  writeWorkspaceDesignFile,
} from "./workspace-files";

function errorResult(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

async function authorizedRoot(raw: unknown): Promise<{ root: string } | { error: string }> {
  const real = await prepareWorkspaceRoot(raw);
  if (!real) return { error: "当前文档未保存或工作区不可用" };
  if (!isKnownWorkspaceRoot(real)) return { error: "当前文档目录未授权" };
  return { root: real };
}

/** pdfjs-dist 的 CMap / 标准字体目录：dev 从 node_modules 找，打包后由 extraResources 放到 Resources/pdfjs/ */
function pdfjsBaseDir(): string | null {
  try {
    if (app?.isPackaged) {
      return findPdfjsResourceDir([join(process.resourcesPath, "pdfjs")]);
    }
    const appPath = app?.getAppPath?.();
    const candidates = [
      ...(appPath ? [join(appPath, "node_modules", "pdfjs-dist")] : []),
      join(process.cwd(), "node_modules", "pdfjs-dist"),
    ];
    return findPdfjsResourceDir(candidates);
  } catch {
    // 测试环境缺少 app 时退化为无资源路径
    return null;
  }
}

function bytesOf(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) return Uint8Array.from(raw as number[]);
  return null;
}

export function registerAiFileChannels(): void {
  ipcMain.handle(CHANNELS.aiReadWorkspaceFile, async (_event, raw: unknown) => {
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const started = Date.now();
    const authorized = await authorizedRoot(input.root);
    if ("error" in authorized) {
      logApp("warn", "ai/file read denied", { error: authorized.error });
      return errorResult(authorized.error);
    }
    const result = await readWorkspaceTextFile(authorized.root, input.path, {
      startLine: input.startLine,
      endLine: input.endLine,
      full: input.full === true,
    });
    if (result.ok) {
      logApp("info", "ai/file read ok", {
        path: result.path,
        bytes: result.bytes,
        lines: result.totalLines,
        ms: Date.now() - started,
      });
    } else {
      logApp("warn", "ai/file read failed", {
        path: typeof input.path === "string" ? input.path.slice(0, 200) : undefined,
        error: result.error,
        ms: Date.now() - started,
      });
    }
    return result;
  });

  ipcMain.handle(CHANNELS.aiListWorkspaceFiles, async (_event, rawRoot: unknown) => {
    const started = Date.now();
    const authorized = await authorizedRoot(rawRoot);
    if ("error" in authorized) {
      logApp("warn", "ai/file list denied", { error: authorized.error });
      return { ok: false, error: authorized.error, files: [] };
    }
    const result = await listWorkspaceTextFiles(authorized.root);
    logApp("info", "ai/file list ok", { files: result.files.length, ms: Date.now() - started });
    return result;
  });

  ipcMain.handle(CHANNELS.aiListWorkspaceAttachments, async (_event, rawRoot: unknown) => {
    const started = Date.now();
    const authorized = await authorizedRoot(rawRoot);
    if ("error" in authorized) {
      logApp("warn", "ai/mention list denied", { error: authorized.error });
      return { ok: false, error: authorized.error, files: [] };
    }
    const result = await listWorkspaceAttachmentFiles(authorized.root);
    logApp("info", "ai/mention list ok", {
      files: result.files.length,
      truncated: result.truncated === true,
      ms: Date.now() - started,
    });
    return result;
  });

  ipcMain.handle(CHANNELS.aiReadWorkspaceAttachment, async (_event, raw: unknown) => {
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const started = Date.now();
    const authorized = await authorizedRoot(input.root);
    if ("error" in authorized) {
      logApp("warn", "ai/mention read denied", { error: authorized.error });
      return { ok: false, code: "unreadable", error: authorized.error };
    }
    const rawResult = await readWorkspaceAttachmentRaw(authorized.root, input.path);
    if (!rawResult.ok) {
      logApp("warn", "ai/mention read failed", {
        path: typeof input.path === "string" ? input.path.slice(0, 200) : undefined,
        code: rawResult.code,
        error: rawResult.error,
        ms: Date.now() - started,
      });
      return rawResult;
    }
    if (rawResult.kind === "text" || rawResult.kind === "image") {
      logApp("info", "ai/mention read ok", {
        path: rawResult.path,
        kind: rawResult.kind,
        bytes: rawResult.size,
        ms: Date.now() - started,
      });
      if (rawResult.kind === "text") {
        return {
          ok: true,
          kind: rawResult.kind,
          path: rawResult.path,
          content: rawResult.content,
          size: rawResult.size,
          truncated: false,
        };
      }
      return {
        ok: true,
        kind: rawResult.kind,
        path: rawResult.path,
        bytes: rawResult.bytes,
        size: rawResult.size,
      };
    }
    const result = await extractAttachmentInWorker(basename(rawResult.path), rawResult.bytes, pdfjsBaseDir());
    if (result.ok) {
      logApp("info", "ai/mention read ok", {
        path: rawResult.path,
        kind: rawResult.kind,
        bytes: rawResult.size,
        pages: result.pages,
        chars: result.content?.length ?? 0,
        truncated: result.truncated === true,
        ms: Date.now() - started,
      });
    } else {
      logApp("warn", "ai/mention read failed", {
        path: rawResult.path,
        kind: rawResult.kind,
        code: result.code,
        bytes: rawResult.size,
        ms: Date.now() - started,
      });
    }
    return { ...result, path: rawResult.path, size: rawResult.size };
  });

  ipcMain.handle(CHANNELS.aiExtractAttachment, async (_event, raw: unknown) => {
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const started = Date.now();
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 200) : "";
    const bytes = bytesOf(input.bytes);
    if (!name || !bytes) {
      logApp("warn", "ai/attachment extract invalid input", { bytes: bytes?.length ?? 0 });
      return { ok: false, code: "unreadable", error: "无法解析文件" };
    }
    if (bytes.length > MAX_AI_DOCUMENT_BYTES) {
      logApp("warn", "ai/attachment extract failed", {
        name,
        code: "too_large",
        bytes: bytes.length,
        ms: Date.now() - started,
      });
      return { ok: false, code: "too_large", error: "文件超过 20MB 上限" };
    }
    const result = await extractAttachmentInWorker(name, bytes, pdfjsBaseDir());
    if (result.ok) {
      logApp("info", "ai/attachment extract ok", {
        name,
        kind: result.kind,
        bytes: bytes.length,
        pages: result.pages,
        chars: result.content?.length ?? 0,
        truncated: result.truncated === true,
        ms: Date.now() - started,
      });
    } else {
      logApp("warn", "ai/attachment extract failed", {
        name,
        code: result.code,
        bytes: bytes.length,
        ms: Date.now() - started,
      });
    }
    return result;
  });

  ipcMain.handle(CHANNELS.aiWriteDesignSpec, async (_event, rawRoot: unknown, content: unknown) => {
    const started = Date.now();
    const authorized = await authorizedRoot(rawRoot);
    if ("error" in authorized) {
      logApp("warn", "ai/design write denied", { error: authorized.error });
      return errorResult("请先保存当前文档到本地，再生成 design.md");
    }
    const result = await writeWorkspaceDesignFile(authorized.root, content);
    if (result.ok) {
      logApp("info", "ai/design write ok", {
        path: result.path,
        bytes: result.bytes,
        ms: Date.now() - started,
      });
    } else {
      logApp("warn", "ai/design write failed", { error: result.error, ms: Date.now() - started });
    }
    return result;
  });
}
