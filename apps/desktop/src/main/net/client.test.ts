import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
// client.ts 在模块加载时 import electron；测试全部走注入的 transport，不碰真实 net。
vi.mock("electron", () => ({ net: {}, app: {}, session: { fromPartition: vi.fn(() => ({})) } }));

import {
  requestBytes,
  requestStatus,
  requestStream,
  type HopResult,
  type RequestOptions,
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

  it("跨 origin 重定向剥离认证头与供应商 Key 头，同源保留", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    let hop = 0;
    const transport: Transport = async (url, options) => {
      seen.push(options.headers ? { ...options.headers } : undefined);
      hop += 1;
      if (hop === 1) return redirect("https://a.example/same");
      if (hop === 2) return redirect("https://b.example/cross");
      return { kind: "response", result: response(url.toString()) };
    };
    await requestStream(
      "https://a.example/start",
      {
        headers: {
          Authorization: "Bearer secret",
          Cookie: "s=1",
          "x-api-key": "ant-secret",
          "x-goog-api-key": "google-secret",
          "X-Trace": "keep",
        },
      },
      transport,
    );
    expect(seen[0]?.Authorization).toBe("Bearer secret");
    expect(seen[1]?.Authorization).toBe("Bearer secret");
    expect(seen[2]?.Authorization).toBeUndefined();
    expect(seen[2]?.Cookie).toBeUndefined();
    expect(seen[2]?.["x-api-key"]).toBeUndefined();
    expect(seen[2]?.["x-goog-api-key"]).toBeUndefined();
    expect(seen[2]?.["X-Trace"]).toBe("keep");
  });

  it("policy 逐跳校验，跨 origin 重定向前拦住", async () => {
    const { transport, seen } = scripted([redirect("https://evil.example/x")]);
    await expect(
      requestStream("https://api.example/x", { policy: (url) => url.origin === "https://api.example" }, transport),
    ).rejects.toThrow(t("network.hostNotAllowed", { url: "https://evil.example/x" }));
    expect(seen).toEqual(["https://api.example/x"]);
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

  it("响应头回来之后 signal 中止会掐掉正在读的响应体（超时依赖这条链路）", async () => {
    let aborted = false;
    const stream = new PassThrough();
    const result: RequestResult = {
      url: "https://a.example/slow",
      status: 200,
      headers: {},
      stream,
      abort: () => {
        aborted = true;
        stream.destroy(new Error("aborted"));
      },
    };
    const { transport } = scripted([{ kind: "response", result }]);
    const controller = new AbortController();
    const pending = requestBytes("https://a.example/slow", { signal: controller.signal }, transport);
    stream.write("partial");
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(aborted).toBe(true);
  });
});

describe("POST 表单", () => {
  it("method 与 body 原样透传给 transport", async () => {
    const seen: { options?: RequestOptions } = {};
    const transport: Transport = async (url, options) => {
      seen.options = options;
      return { kind: "response", result: response(url.toString()) };
    };
    await requestBytes("https://api.example/x", { method: "POST", body: "a=1" }, transport);
    expect(seen.options?.method).toBe("POST");
    expect(seen.options?.body).toBe("a=1");
  });
});

describe("POST 表单", () => {
  it("method 与 body 原样透传给 transport", async () => {
    const seen: { options?: RequestOptions } = {};
    const transport: Transport = async (url, options) => {
      seen.options = options;
      return { kind: "response", result: response(url.toString()) };
    };
    await requestBytes("https://api.example/x", { method: "POST", body: "a=1" }, transport);
    expect(seen.options?.method).toBe("POST");
    expect(seen.options?.body).toBe("a=1");
  });
});

describe("无缓存请求头", () => {
  it("默认每跳带 cache-control: no-store，跨源重定向后仍保留", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    let hop = 0;
    const transport: Transport = async (url, options) => {
      seen.push(options.headers ? { ...options.headers } : undefined);
      hop += 1;
      if (hop === 1) return redirect("https://b.example/2");
      return { kind: "response", result: response(url.toString()) };
    };
    await requestStream("https://a.example/1", { headers: { Authorization: "Bearer x" } }, transport);
    expect(seen[0]?.["cache-control"]).toBe("no-store");
    expect(seen[1]?.["cache-control"]).toBe("no-store");
    expect(seen[1]?.Authorization).toBeUndefined();
  });

  it("调用方显式 cache-control 优先，且不会重复补一条", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const transport: Transport = async (url, options) => {
      seen.push(options.headers ? { ...options.headers } : undefined);
      return { kind: "response", result: response(url.toString()) };
    };
    await requestStream("https://a.example/1", { headers: { "Cache-Control": "max-age=0" } }, transport);
    const keys = Object.keys(seen[0] ?? {}).filter((key) => key.toLowerCase() === "cache-control");
    expect(keys).toEqual(["Cache-Control"]);
    expect(seen[0]?.["Cache-Control"]).toBe("max-age=0");
  });
});
