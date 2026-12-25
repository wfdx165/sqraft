/**
 * 附件解析 utilityProcess 入口（由主进程 utilityProcess.fork 启动）：
 * 把同步解压 Office XML / PDF.js 文本提取移出主进程事件循环；
 * 只接收/回传纯值，不访问网络、不写盘。
 */
import type { AiExtractAttachmentResult } from "../../shared/ipc";
import type { AttachmentWorkerRequest, AttachmentWorkerResponse } from "./attachment-protocol";
import { extractAttachmentText } from "./attachments";
import { pdfjsResourceOptions } from "./pdfjs-resources";

export async function runAttachmentWorkerRequest(
  request: AttachmentWorkerRequest,
): Promise<AiExtractAttachmentResult> {
  const resources = request.pdfjsBaseDir ? pdfjsResourceOptions(request.pdfjsBaseDir) : {};
  return extractAttachmentText(request.name, request.bytes, resources);
}

const parentPort = process.parentPort;
if (parentPort) {
  parentPort.on("message", (event) => {
    const request = event.data as AttachmentWorkerRequest;
    void runAttachmentWorkerRequest(request)
      .then((result) => {
        parentPort.postMessage({ id: request.id, result } satisfies AttachmentWorkerResponse);
      })
      .catch((error: unknown) => {
        parentPort.postMessage({
          id: request.id,
          fatal: error instanceof Error ? error.message : String(error),
        } satisfies AttachmentWorkerResponse);
      });
  });
}
