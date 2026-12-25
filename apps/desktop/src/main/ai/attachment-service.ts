/** 主进程附件解析服务：经 Electron utilityProcess 调用 attachment-worker.js（打包后在 asar 内同样可加载）。 */
import { utilityProcess } from "electron";
import { join } from "node:path";
import type { AiExtractAttachmentResult } from "../../shared/ipc";
import { AttachmentExtractionPool, type AttachmentWorkerProcess } from "./attachment-pool";

let pool: AttachmentExtractionPool | null = null;

function spawnWorker(): AttachmentWorkerProcess {
  const workerPath = join(__dirname, "attachment-worker.js");
  return utilityProcess.fork(workerPath, [], {
    serviceName: "Sqraft Attachment Parser",
    stdio: "ignore",
  }) as unknown as AttachmentWorkerProcess;
}

function getPool(): AttachmentExtractionPool {
  pool ??= new AttachmentExtractionPool({ spawn: spawnWorker });
  return pool;
}

export function extractAttachmentInWorker(
  name: string,
  bytes: Uint8Array,
  pdfjsBaseDir: string | null,
): Promise<AiExtractAttachmentResult> {
  return getPool().extract(name, bytes, pdfjsBaseDir);
}

/** 应用退出时终止 worker 并结算未完成的请求 */
export function shutdownAttachmentWorker(): void {
  pool?.shutdown();
  pool = null;
}
