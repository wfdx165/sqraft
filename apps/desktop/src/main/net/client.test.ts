import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
// client.ts 在模块加载时 import electron；测试全部走注入的 transport，不碰真实 net。
vi.mock("electron", () => ({ net: {}, app: {} }));

import {
  requestBytes,
  requestStatus,
  requestStream,
  type HopResult,
  type RequestResult,
  type Transport,
} from "./client";
import { t } from "../i18n";

function response(url: string, status = 200, headers: Record<string, string> = {}, body = ""): RequestResult {
  return {
    url,
    status,
    headers,
    stream: Readable.from(body ? [Buffer.from(body)] : []),
    abort: () => {},
  };
}

/** 按脚本回放的假 transport：记录每次要请求的地址，返回下一跳的结果。 */
function scripted(hops: HopResult[]): { transport: Transport; seen: string[] } {
  const seen: string[] = [];
  let index = 0;
  const transport: Transport = async (url) => {
    seen.push(url.toString());
    const next = hops[Math.min(index, hops.length - 1)];
    index += 1;
    return next;
  };
  return { transport, seen };
}

const redirect = (location: string): HopResult => ({ kind: "redirect", location });

describe("逐跳校验与重定向", () => {
  it("policy 拒绝时这一跳根本不发", async () => {
    const { transport, seen } = scripted([{ kind: "response", result: response("https://evil.example/x") }]);
    await expect(
      requestStream("https://evil.example/x", { policy: (url) => url.hostname === "github.com" }, transport),
    ).rejects.toThrow(t("network.hostNotAllowed", { url: "https://evil.example/x" }));
    expect(seen).toEqual([]);
  });

  it("3 跳内到达终点，返回实际拿到响应的地址", async () => {
    const { transport, seen } = scripted([
      redirect("https://b.example/2"),
      redirect("https://c.example/3"),
      { kind: "response", result: response("https://c.example/3") },
    ]);
    const result = await requestStream("https://a.example/1", {}, transport);
    expect(result.url).toBe("https://c.example/3");
    expect(seen).toEqual(["https://a.example/1", "https://b.example/2", "https://c.example/3"]);
  });

  it("超过 maxRedirects 报 tooManyRedirects", async () => {
    const { transport, seen } = scripted([redirect("https://a.example/next")]);
    await expect(requestStream("https://a.example/1", { maxRedirects: 2 }, transport)).rejects.toThrow(
      t("network.tooManyRedirects"),
    );
    // hop = 0,1,2 各发一次，第 3 次的重定向已经没预算
    expect(seen).toHaveLength(3);
  });

  it("https → http 的降级立即拒绝，且不再发下一跳", async () => {
    const { transport, seen } = scripted([redirect("http://a.example/plain")]);
    await expect(requestStream("https://a.example/x", {}, transport)).rejects.toThrow(
      t("network.redirectInsecure"),
    );
    expect(seen).toEqual(["https://a.example/x"]);
  });

  it("重定向到非 http(s) 的地址报 redirectInvalid", async () => {
    const { transport } = scripted([redirect("ftp://a.example/x")]);
    await expect(requestStream("https://a.example/x", {}, transport)).rejects.toThrow(
      t("network.redirectInvalid"),
    );
  });

  it("换协议以外的相对地址按当前地址解析", async () => {
    const { transport, seen } = scripted([
      redirect("/moved"),
      { kind: "response", result: response("https://a.example/moved") },
    ]);
    await requestStream("https://a.example/dir/file", {}, transport);
    expect(seen).toEqual(["https://a.example/dir/file", "https://a.example/moved"]);
  });
});

describe("响应体上限与中止", () => {
  it("content-length 超限时直接拒收", async () => {
    let aborted = false;
    const result = response("https://a.example/big", 200, { "content-length": "2048" }, "x");
    result.abort = () => {
      aborted = true;
    };
    const { transport } = scripted([{ kind: "response", result }]);
    await expect(requestBytes("https://a.example/big", { maxBytes: 1024 }, transport)).rejects.toThrow(
      t("network.tooLarge"),
    );
    expect(aborted).toBe(true);
  });

  it("流里读超 maxBytes 时中止并报 tooLarge", async () => {
    const result = response("https://a.example/big", 200, {}, "0123456789");
    const { transport } = scripted([{ kind: "response", result }]);
    await expect(requestBytes("https://a.example/big", { maxBytes: 4 }, transport)).rejects.toThrow(
      t("network.tooLarge"),
    );
  });

  it("正常读完返回字节", async () => {
    const { transport } = scripted([{ kind: "response", result: response("https://a.example/j", 200, {}, "{}") }]);
    const result = await requestBytes("https://a.example/j", {}, transport);
    expect(new TextDecoder().decode(result.bytes)).toBe("{}");
  });

  it("已中止的 signal 会立刻掐掉响应体", async () => {
    let aborted = false;
    const result = response("https://a.example/j");
    result.abort = () => {
      aborted = true;
    };
    const { transport } = scripted([{ kind: "response", result }]);
    const controller = new AbortController();
    controller.abort();
    await requestStatus("https://a.example/j", { signal: controller.signal }, transport);
    expect(aborted).toBe(true);
  });
});
