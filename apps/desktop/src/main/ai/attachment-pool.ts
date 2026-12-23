/**
 * 附件解析任务池（纯 Node，不依赖 electron，便于单测）：
 * 同一时间只让一个解析任务进入 worker，其余排队；单文件超时或 worker 崩溃时
 * 终止旧 worker 并让后续任务重新拉起，保证主进程事件循环不被同步解压 / PDF 提取阻塞。
 */
import type { AiExtractAttachmentResult } from "../../shared/ipc";
import type { AiAttachmentErrorCode } from "../../shared/ai-files";
import type { AttachmentWorkerRequest, AttachmentWorkerResponse } from "./attachment-protocol";

/** 单个附件解析超时（毫秒）：超时终止 worker 并返回 timeout */
export const ATTACHMENT_EXTRACTION_TIMEOUT_MS = 30_000;

/** 只用到 utilityProcess 的这对方法，单测注入假实现 */
export interface AttachmentWorkerProcess {
  postMessage(message: unknown): void;
  kill(): boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
}

export interface AttachmentPoolOptions {
  spawn: () => AttachmentWorkerProcess;
  timeoutMs?: number;
}

interface PendingJob {
  id: number;
  name: string;
  bytes: Uint8Array;
  pdfjsBaseDir: string | null;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (result: AiExtractAttachmentResult) => void;
}

export class AttachmentExtractionPool {
  private child: AttachmentWorkerProcess | null = null;
  private current: PendingJob | null = null;
  private queue: PendingJob[] = [];
  private nextId = 1;
  private readonly timeoutMs: number;

  constructor(private readonly options: AttachmentPoolOptions) {
    this.timeoutMs = options.timeoutMs ?? ATTACHMENT_EXTRACTION_TIMEOUT_MS;
  }

  extract(name: string, bytes: Uint8Array, pdfjsBaseDir: string | null): Promise<AiExtractAttachmentResult> {
    return new Promise((resolve) => {
      this.queue.push({
        id: this.nextId,
        name,
        bytes,
        pdfjsBaseDir,
        timer: null,
        resolve,
      });
      this.nextId += 1;
      this.pump();
    });
  }

  /** 应用退出时调用：结算所有等待中的请求并终止 worker */
  shutdown(): void {
    this.failAll({ ok: false, code: "unreadable", error: "附件解析已取消" });
    this.releaseChild();
  }

  private releaseChild(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill();
    } catch {
      // 已退出 / 无法终止都不影响后续流程
    }
  }

  private failCurrent(code: AiAttachmentErrorCode, error: string): void {
    const job = this.current;
    if (!job) return;
    this.current = null;
    if (job.timer) clearTimeout(job.timer);
    job.resolve({ ok: false, code, error });
  }

  private failAll(result: AiExtractAttachmentResult): void {
    const current = this.current;
    this.current = null;
    if (current) {
      if (current.timer) clearTimeout(current.timer);
      current.resolve(result);
    }
    const queued = this.queue;
    this.queue = [];
    for (const job of queued) job.resolve(result);
  }

  private ensureChild(): AttachmentWorkerProcess {
    if (this.child) return this.child;
    const child = this.options.spawn();
    this.child = child;
    child.on("message", (message) => this.onMessage(child, message));
    child.on("exit", () => this.onExit(child));
    return child;
  }

  private onMessage(child: AttachmentWorkerProcess, raw: unknown): void {
    if (child !== this.child) return;
    if (!raw || typeof raw !== "object") return;
    const message = raw as Partial<AttachmentWorkerResponse>;
    if (typeof message.id !== "number") return;
    const job = this.current;
    if (!job || job.id !== message.id) return;
    if (job.timer) clearTimeout(job.timer);
    this.current = null;
    if ("result" in message && message.result && typeof message.result === "object") {
      job.resolve(message.result);
    } else {
      job.resolve({
        ok: false,
        code: "unreadable",
        error: "fatal" in message && typeof message.fatal === "string" ? message.fatal : "无法解析文件",
      });
    }
    this.pump();
  }

  private onExit(child: AttachmentWorkerProcess): void {
    if (child !== this.child) return;
    this.child = null;
    if (!this.current) return;
    this.failCurrent("unreadable", "附件解析进程意外退出");
    this.pump();
  }

  private onTimeout(job: PendingJob): void {
    if (this.current !== job) return;
    this.failCurrent("timeout", "文件解析超时");
    // 同步解压 / PDF 解析无法中断，直接终止 worker，下一次任务重新拉起
    this.releaseChild();
    this.pump();
  }

  private pump(): void {
    if (this.current) return;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.current = job;
      let child: AttachmentWorkerProcess;
      try {
        child = this.ensureChild();
      } catch (error) {
        this.failCurrent("unreadable", error instanceof Error ? error.message : "无法启动附件解析进程");
        this.releaseChild();
        continue;
      }
      job.timer = setTimeout(() => this.onTimeout(job), this.timeoutMs);
      try {
        const request: AttachmentWorkerRequest = {
          id: job.id,
          name: job.name,
          bytes: job.bytes,
          pdfjsBaseDir: job.pdfjsBaseDir,
        };
        child.postMessage(request);
        return;
      } catch (error) {
        this.failCurrent("unreadable", error instanceof Error ? error.message : "无法发送附件解析任务");
        this.releaseChild();
      }
    }
  }
}
