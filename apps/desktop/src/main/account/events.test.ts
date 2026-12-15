import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { RequestResult } from "../net/client";
import { AccountApiError } from "./api";
import { parseEventBlock, retryDelayMs, runEventLoop, subscribe, type EventsDeps, type EventLoopOptions } from "./events";

function result(chunks: string[], headers: Record<string, string> = { "content-type": "text/event-stream" }): RequestResult {
  return {
    url: "https://api.example.com/api/front/auth/events",
    status: 200,
    headers,
    stream: Readable.from(chunks.map((chunk) => Buffer.from(chunk))),
    abort: () => undefined,
  };
}

function deps(response: RequestResult): { deps: EventsDeps; calls: { url: string; headers: Record<string, string> }[] } {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  return {
    deps: {
      baseUrl: "https://api.example.com/",
      open: async (url, options) => {
        calls.push({ url, headers: (options.headers ?? {}) as Record<string, string> });
        return response;
      },
    },
    calls,
  };
}

function collect(): { codes: number[]; onRevoke: (code: number) => void } {
  const codes: number[] = [];
  return { codes, onRevoke: (code) => codes.push(code) };
}

describe("retryDelayMs", () => {
  it("backs off and caps at 30 seconds", () => {
    expect(retryDelayMs(0)).toBe(1_000);
    expect(retryDelayMs(1)).toBe(2_000);
    expect(retryDelayMs(2)).toBe(4_000);
    expect(retryDelayMs(9)).toBe(30_000);
  });
});

describe("parseEventBlock", () => {
  it("reads the code from a data line", () => {
    expect(parseEventBlock('event: revoke\ndata: {"code":2011}')).toBe(2011);
  });

  it("ignores comments and malformed payloads", () => {
    expect(parseEventBlock(": keepalive")).toBeNull();
    expect(parseEventBlock("event: revoke\ndata: not json")).toBeNull();
    expect(parseEventBlock('data: {"code":"2011"}')).toBeNull();
  });

  it("ignores non-revoke events and joins multi-line data", () => {
    expect(parseEventBlock('event: message\ndata: {"code":2011}')).toBeNull();
    expect(parseEventBlock('event: revoke\r\ndata: {"code":\r\ndata: 2009}')).toBe(2009);
  });
});

describe("runEventLoop 重连退避", () => {
  it("连续失败按 1/2/4/8/16/30 秒退避，连接成功建立后归零", async () => {
    const delays: number[] = [];
    let connects = 0;
    const controller = new AbortController();
    const options: EventLoopOptions = {
      signal: controller.signal,
      connect: async (_onRevoke, onOpen) => {
        connects += 1;
        if (connects === 3) onOpen();
        if (connects >= 6) controller.abort();
        throw new Error("down");
      },
      onRevoke: () => undefined,
      onError: () => undefined,
      sleep: async (ms) => {
        delays.push(ms);
      },
      shouldStop: () => false,
    };
    await runEventLoop(options);
    // 前两次失败：1s、2s；第三次成功建立但立刻又失败 → 从 1s 重新开始
    expect(delays.slice(0, 5)).toEqual([1_000, 2_000, 1_000, 2_000, 4_000]);
  });

  it("终止事件后不再重试", async () => {
    let stopped = false;
    let sleeps = 0;
    await runEventLoop({
      signal: new AbortController().signal,
      connect: async (onRevoke, onOpen) => {
        onOpen();
        await onRevoke(2011);
      },
      onRevoke: () => {
        stopped = true;
      },
      sleep: async () => {
        sleeps += 1;
      },
      shouldStop: () => stopped,
    });
    expect(sleeps).toBe(0);
  });
});

describe("subscribe", () => {
  it("sends the bearer token and delivers the revoke code", async () => {
    const { deps: eventsDeps, calls } = deps(result(['event: revoke\ndata: {"code":2011}\n\n']));
    const { codes, onRevoke } = collect();

    await subscribe(eventsDeps, "raw-token", onRevoke, new AbortController().signal);

    expect(codes).toEqual([2011]);
    expect(calls[0]!.url).toBe("https://api.example.com/api/front/auth/events");
    expect(calls[0]!.headers.authorization).toBe("Bearer raw-token");
    expect(calls[0]!.headers.accept).toBe("text/event-stream");
  });

  it("parses events split across chunks and ignores keepalives", async () => {
    const { deps: eventsDeps } = deps(result([": keepalive\n\n", 'event: revoke\ndata: {"code":', "2009}\n\n"]));
    const { codes, onRevoke } = collect();

    await subscribe(eventsDeps, "raw-token", onRevoke, new AbortController().signal);

    expect(codes).toEqual([2009]);
  });

  it("returns without a code when the stream only has keepalives", async () => {
    const { deps: eventsDeps } = deps(result([": keepalive\n\n"]));
    const { codes, onRevoke } = collect();

    await subscribe(eventsDeps, "raw-token", onRevoke, new AbortController().signal);

    expect(codes).toEqual([]);
  });

  it("支持 CRLF 分帧与半截分隔符", async () => {
    const { deps: eventsDeps } = deps(
      result([': keepalive\r\n\r\n', 'event: revoke\r\ndata: {"code":2011}\r', "\n\r\n"]),
    );
    const { codes, onRevoke } = collect();
    await subscribe(eventsDeps, "raw-token", onRevoke, new AbortController().signal);
    expect(codes).toEqual([2011]);
  });

  it("建连成功回调 onOpen，且请求带同源 policy", async () => {
    let opened = 0;
    const captured: Array<Record<string, unknown>> = [];
    const eventsDeps: EventsDeps = {
      baseUrl: "https://api.example.com/",
      open: async (_url, options) => {
        captured.push(options as Record<string, unknown>);
        return result(['event: revoke\ndata: {"code":2011}\n\n']);
      },
    };
    await subscribe(
      eventsDeps,
      "raw-token",
      () => undefined,
      new AbortController().signal,
      () => {
        opened += 1;
      },
    );
    expect(opened).toBe(1);
    const policy = captured[0]?.policy as ((url: URL) => boolean) | undefined;
    expect(policy?.(new URL("https://api.example.com/events"))).toBe(true);
    expect(policy?.(new URL("https://evil.example/events"))).toBe(false);
  });

  it("throws the envelope code returned before the stream", async () => {
    const { deps: eventsDeps } = deps(
      result(['{"code":2009,"msg":"登录已过期，请重新登录","data":null}'], { "content-type": "application/json; charset=utf-8" }),
    );

    await expect(
      subscribe(eventsDeps, "raw-token", () => undefined, new AbortController().signal),
    ).rejects.toMatchObject({ code: 2009 });
  });

  it("treats a non-200 response as a network-style failure", async () => {
    const response = result(["down"], { "content-type": "text/plain" });
    response.status = 502;
    const { deps: eventsDeps } = deps(response);

    await expect(
      subscribe(eventsDeps, "raw-token", () => undefined, new AbortController().signal),
    ).rejects.toBeInstanceOf(AccountApiError);
  });
});
