/** 主进程 ↔ 附件解析 utilityProcess 的消息协议（只传可结构化克隆的纯值）。 */
import type { AiExtractAttachmentResult } from "../../shared/ipc";

export interface AttachmentWorkerRequest {
  id: number;
  name: string;
  bytes: Uint8Array;
  /** pdfjs-dist 资源目录（含 cmaps / standard_fonts）；null 表示不可用 */
  pdfjsBaseDir: string | null;
}

export type AttachmentWorkerResponse =
  | { id: number; result: AiExtractAttachmentResult }
  | { id: number; fatal: string };
