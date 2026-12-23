import { describe, expect, it, vi } from "vitest";
import { AttachmentExtractionPool, type AttachmentWorkerProcess } from "./attachment-pool";
import type { AttachmentWorkerRequest } from "./attachment-protocol";

class FakeWorker implements AttachmentWorkerProcess {
  readonly posted: AttachmentWorkerRequest[] = [];
  killed = false;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  postMessage(message: unknown): void {
    this.posted.push(message as AttachmentWorkerRequest);
  }

  kill(): boolean {
    this.killed = true;
    this.emit("exit", 0);
    return true;
  }

  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  on(
    event: "message" | "exit",
    listener: ((message: unknown) => void) | ((code: number) => void),
  ): unknown {
    const current = this.listeners.get(event) ?? [];
    current.push(listener as (...args: unknown[]) => void);
    this.listeners.set(event, current);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  reply(id: number, result: Record<string, unknown>): void {
    this.emit("message", { id, result });
  }
}

function setup(timeoutMs = 1000): { pool: AttachmentExtractionPool; workers: FakeWorker[] } {
  const workers: FakeWorker[] = [];
  const pool = new AttachmentExtractionPool({
    spawn: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    timeoutMs,
  });
  return { pool, workers };
}

describe("附件解析任务池", () => {
  it("同一时间只派发一个任务并顺序排队，结果与错误码原样回传", async () => {
    const { pool, workers } = setup();
    const first = pool.extract("a.pdf", new Uint8Array([1]), "/res");
    expect(workers).toHaveLength(1);
    expect(workers[0]!.posted).toEqual([
      { id: 1, name: "a.pdf", bytes: new Uint8Array([1]), pdfjsBaseDir: "/res" },
    ]);

    const second = pool.extract("b.docx", new Uint8Array([2]), null);
    expect(workers[0]!.posted).toHaveLength(1);

    workers[0]!.reply(1, { ok: true, kind: "pdf", content: "A" });
    expect(await first).toEqual({ ok: true, kind: "pdf", content: "A" });
    expect(workers[0]!.posted).toHaveLength(2);
    expect(workers[0]!.posted[1]).toMatchObject({ id: 2, name: "b.docx", pdfjsBaseDir: null });

    workers[0]!.reply(2, { ok: false, code: "scanned", error: "扫描件" });
    expect(await second).toEqual({ ok: false, code: "scanned", error: "扫描件" });
    expect(workers).toHaveLength(1);
  });

  it("超时终止 worker 并返回 timeout，后续请求重新拉起 worker", async () => {
    vi.useFakeTimers();
    try {
      const { pool, workers } = setup(5000);
      const timedOut = pool.extract("big.pdf", new Uint8Array([1]), null);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await timedOut).toEqual({ ok: false, code: "timeout", error: "文件解析超时" });
      expect(workers[0]!.killed).toBe(true);

      const next = pool.extract("next.pdf", new Uint8Array([2]), null);
      expect(workers).toHaveLength(2);
      expect(workers[1]!.posted[0]).toMatchObject({ id: 2, name: "next.pdf" });
      workers[1]!.reply(2, { ok: true, kind: "pdf", content: "ok" });
      expect(await next).toEqual({ ok: true, kind: "pdf", content: "ok" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("worker 意外退出时当前请求返回 unreadable，下一次重新拉起", async () => {
    const { pool, workers } = setup();
    const first = pool.extract("a.docx", new Uint8Array([1]), null);
    workers[0]!.emit("exit", 1);
    expect(await first).toEqual({ ok: false, code: "unreadable", error: "附件解析进程意外退出" });

    const second = pool.extract("b.docx", new Uint8Array([2]), null);
    expect(workers).toHaveLength(2);
    workers[1]!.reply(2, { ok: true, kind: "docx", content: "ok" });
    expect(await second).toEqual({ ok: true, kind: "docx", content: "ok" });
  });

  it("创建 worker 失败时返回 unreadable 并继续处理队列", async () => {
    let attempts = 0;
    const workers: FakeWorker[] = [];
    const pool = new AttachmentExtractionPool({
      spawn: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("fork failed");
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      timeoutMs: 1000,
    });
    const first = pool.extract("a.pdf", new Uint8Array([1]), null);
    const second = pool.extract("b.pdf", new Uint8Array([2]), null);
    expect(await first).toEqual({ ok: false, code: "unreadable", error: "fork failed" });
    expect(workers).toHaveLength(1);
    workers[0]!.reply(2, { ok: true, kind: "pdf", content: "ok" });
    expect(await second).toEqual({ ok: true, kind: "pdf", content: "ok" });
  });

  it("shutdown 结算当前与排队请求并终止 worker", async () => {
    const { pool, workers } = setup();
    const first = pool.extract("a.pdf", new Uint8Array([1]), null);
    const second = pool.extract("b.pdf", new Uint8Array([2]), null);
    pool.shutdown();
    expect(workers[0]!.killed).toBe(true);
    expect(await first).toEqual({ ok: false, code: "unreadable", error: "附件解析已取消" });
    expect(await second).toEqual({ ok: false, code: "unreadable", error: "附件解析已取消" });
  });
});
