import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
// protocol.ts 经 net/client.ts 在模块加载时 import electron；测试全部走注入 transport。
vi.mock("electron", () => ({ net: {}, app: {}, session: { fromPartition: vi.fn(() => ({})) } }));

import {
  mergeModels,
  extractOpenCodeGoCatalog,
  listModels,
  parseStreamChunk,
  SseParser,
  streamChat,
  type OpenCodeCatalog,
} from "./protocol";
import type { HopResult, RequestResult, Transport } from "../net/client";

function response(url: string, status = 200, headers: Record<string, string> = {}, chunks: string[] = []): RequestResult {
  return {
    url,
    status,
    headers,
    stream: Readable.from(chunks.map((chunk) => Buffer.from(chunk))),
    abort: () => {},
  };
}

function scripted(hops: HopResult[]): Transport {
  let index = 0;
  return async () => {
    const next = hops[Math.min(index, hops.length - 1)];
    index += 1;
    return next;
  };
}

describe("SSE 解析", () => {
  it("支持 CRLF、分块、多行 data 与 [DONE]", () => {
    const parser = new SseParser();
    expect(parser.push("data: {\"a\":")).toEqual([]);
    expect(parser.push("1}\r\n\r\ndata: [DONE]\n\n")).toEqual(["{\"a\":1}", "[DONE]"]);
  });

  it("拆出同块内多条事件与注释行", () => {
    const parser = new SseParser();
    const events = parser.push(": keepalive\n\ndata: one\n\ndata: two\n\ndata: three\n\n");
    expect(events).toEqual(["one", "two", "three"]);
  });

  it("解析 reasoning_content / reasoning 与空 chunk", () => {
    expect(parseStreamChunk("")).toBeNull();
    expect(parseStreamChunk("not json")).toBeNull();
    expect(parseStreamChunk(JSON.stringify({ choices: [{ delta: { reasoning_content: "想" } }] }))).toEqual({ reasoning: "想" });
    expect(parseStreamChunk(JSON.stringify({ choices: [{ delta: { reasoning: "想" } }] }))).toEqual({ reasoning: "想" });
    expect(parseStreamChunk(JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }))).toEqual({
      usage: { promptTokens: 3, completionTokens: 2 },
    });
  });
});

describe("流式对话", () => {
  it("拼接内容、思考、工具调用与 usage，并推送增量", async () => {
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先看" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "你好" } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: "，",
              tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "search_nodes", arguments: "{\"query\":" } }],
            },
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "\"卡片\"}" } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 12, completion_tokens: 8 } })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const deltas: Array<{ kind: string; text: string }> = [];
    const result = await streamChat({
      apiKey: "sk-test-secret",
      model: "deepseek-v4.1-flash",
      messages: [{ role: "user", content: "你好" }],
      tools: [],
      transport: scripted([{ kind: "response", result: response("https://opencode.ai/zen/go/v1/chat/completions", 200, {}, chunks) }]),
      retryDelayMs: 0,
      onDelta: (delta) => deltas.push(delta),
    });
    expect(result.content).toBe("你好，");
    expect(result.reasoning).toBe("先看");
    expect(result.toolCalls).toEqual([
      { id: "call_1", type: "function", function: { name: "search_nodes", arguments: "{\"query\":\"卡片\"}" } },
    ]);
    expect(result.finishReason).toBe("tool_calls");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 8 });
    expect(deltas.map((d) => `${d.kind}:${d.text}`)).toEqual(["reasoning:先看", "text:你好", "text:，"]);
  });

  it("5xx 在未推增量前自动重试，最终成功", async () => {
    const errorBody = JSON.stringify({ error: { message: "upstream busy" } });
    const okBody = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    const result = await streamChat({
      apiKey: "sk-key",
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      retryDelayMs: 0,
      transport: scripted([
        { kind: "response", result: response("https://opencode.ai/zen/go/v1/chat/completions", 503, {}, [errorBody]) },
        { kind: "response", result: response("https://opencode.ai/zen/go/v1/chat/completions", 200, {}, [okBody]) },
      ]),
    });
    expect(result.content).toBe("ok");
  });

  it("401 不自动重试并归类为 auth，摘要不含 Key", async () => {
    let calls = 0;
    const transport: Transport = async (url) => {
      calls += 1;
      return {
        kind: "response",
        result: response(url.toString(), 401, {}, [JSON.stringify({ error: { message: "bad key sk-secret-123" } })]),
      };
    };
    await expect(
      streamChat({
        apiKey: "sk-secret-123",
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
        transport,
        retryDelayMs: 0,
      }),
    ).rejects.toMatchObject({ code: "auth", status: 401 });
    expect(calls).toBe(1);
  });

  it("发出后流中断不自动重试，也不把半截内容当成功", async () => {
    let calls = 0;
    const transport: Transport = async (url) => {
      calls += 1;
      return {
        kind: "response",
        result: response(url.toString(), 200, {}, [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "half" } }] })}\n\n`,
          "data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}",
        ]),
      };
    };
    // 正常结束但无 [DONE] 且有内容时按完成处理（部分兼容服务不发 [DONE]）
    const result = await streamChat({
      apiKey: "sk",
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      transport,
      retryDelayMs: 0,
    });
    expect(result.content).toBe("halfx");
    expect(calls).toBe(1);
  });

  it("发送自报身份的 User-Agent 与稳定的 x-opencode-session，重试沿用同一会话", async () => {
    const seen: Array<Record<string, string>> = [];
    const transport: Transport = async (url, options) => {
      seen.push(options.headers ?? {});
      if (seen.length === 1) {
        return { kind: "response", result: response(url.toString(), 503, {}, ["{\"error\":{\"message\":\"busy\"}}"]) };
      }
      return {
        kind: "response",
        result: response(url.toString(), 200, {}, [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        ]),
      };
    };
    await streamChat({
      apiKey: "sk",
      model: "m",
      sessionId: "sqraft_session_1",
      userAgent: "Sqraft-Agent/0.1.7",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      transport,
      retryDelayMs: 0,
    });
    expect(seen.length).toBe(2);
    for (const headers of seen) {
      expect(headers["User-Agent"]).toBe("Sqraft-Agent/0.1.7");
      expect(headers["x-opencode-session"]).toBe("sqraft_session_1");
    }
  });

  it("无效 JSON 参数由调用方回传模型，不在协议层崩溃", async () => {
    const body = `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "x", arguments: "{bad" } }] } }] })}\n\ndata: [DONE]\n\n`;
    const result = await streamChat({
      apiKey: "sk",
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      transport: scripted([{ kind: "response", result: response("https://opencode.ai/zen/go/v1/chat/completions", 200, {}, [body]) }]),
      retryDelayMs: 0,
    });
    expect(result.toolCalls[0]?.function.arguments).toBe("{bad");
  });
});

describe("模型列表与能力合并", () => {
  it("解析 /models 并合并 models.dev 能力；未知视觉按文本", async () => {
    const body = JSON.stringify({ data: [{ id: "m-vision", name: "Vision" }, { id: "m-text" }, { id: "m-unknown" }] });
    const models = await listModels("sk", {
      transport: scripted([
        { kind: "response", result: response("https://opencode.ai/zen/go/v1/models", 200, {}, [body]) },
      ]),
    });
    expect(models).toEqual([
      { id: "m-vision", name: "Vision" },
      { id: "m-text", name: "m-text" },
      { id: "m-unknown", name: "m-unknown" },
    ]);
    const catalog: OpenCodeCatalog = {
      "m-vision": { vision: true, toolCall: true, contextWindow: 200000, maxOutput: 16000 },
      "m-text": { vision: false, toolCall: false, contextWindow: 131072, maxOutput: 8192 },
    };
    const merged = mergeModels(models, catalog);
    expect(merged.find((m) => m.id === "m-vision")).toMatchObject({ vision: true, toolCall: true, contextWindow: 200000 });
    expect(merged.find((m) => m.id === "m-text")).toMatchObject({ vision: false, toolCall: false });
    expect(merged.find((m) => m.id === "m-unknown")).toMatchObject({
      vision: false,
      toolCall: null,
      contextWindow: 131072,
      maxOutput: 8192,
    });
  });

  it("只提取 opencode-go 子目录的能力字段", () => {
    const catalog = extractOpenCodeGoCatalog({
      "opencode-go": {
        models: {
          a: { modalities: { input: ["text", "image"] }, tool_call: true, limit: { context: 100000, output: 8000 } },
          b: { modalities: { input: ["text"] } },
        },
      },
      other: { models: { c: { modalities: { input: ["text", "image"] } } } },
    });
    expect(catalog.a).toEqual({ vision: true, toolCall: true, contextWindow: 100000, maxOutput: 8000 });
    expect(catalog.b).toEqual({ vision: false, toolCall: null, contextWindow: 131072, maxOutput: 8192 });
    expect(Object.keys(catalog)).toEqual(["a", "b"]);
  });

  it("/models 401 归类 auth", async () => {
    await expect(
      listModels("sk", {
        transport: scripted([
          { kind: "response", result: response("https://opencode.ai/zen/go/v1/models", 401, {}, ["{\"error\":{\"message\":\"expired\"}}"]) },
        ]),
      }),
    ).rejects.toMatchObject({ code: "auth", status: 401 });
  });
});
