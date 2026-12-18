import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const fakeSession = { id: "sqraft-http" };
const fromPartition = vi.fn((_partition: string, _options?: { cache?: boolean }) => fakeSession);
const netRequest = vi.fn((options: unknown) => new FakeRequest(options));

class FakeRequest extends EventEmitter {
  readonly options: Record<string, unknown>;
  readonly headers = new Map<string, string>();

  constructor(options: unknown) {
    super();
    this.options = (options ?? {}) as Record<string, unknown>;
  }

  setHeader(key: string, value: string): void {
    this.headers.set(key, value);
  }

  abort(): void {}

  end(): void {
    const response = new PassThrough() as PassThrough & {
      statusCode: number;
      headers: Record<string, string[]>;
    };
    response.statusCode = 200;
    response.headers = {};
    this.emit("response", response);
    response.end();
  }
}

vi.mock("electron", () => ({
  app: {},
  session: { fromPartition },
  net: { request: netRequest },
}));

const { requestStatus } = await import("./client");
const { NET_PARTITION } = await import("./http-session");

describe("net.request 走无缓存 session", () => {
  it("requestOnce 把无缓存 session 传给 net.request，且复用一个 session", async () => {
    expect(await requestStatus("https://a.example/x")).toBe(200);
    expect(await requestStatus("https://a.example/y")).toBe(200);

    expect(fromPartition).toHaveBeenCalledTimes(1);
    expect(fromPartition).toHaveBeenCalledWith(NET_PARTITION, { cache: false });
    expect(netRequest).toHaveBeenCalledTimes(2);
    const options = netRequest.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options).toMatchObject({
      url: "https://a.example/x",
      method: "GET",
      redirect: "manual",
      session: fakeSession,
    });
  });
});
