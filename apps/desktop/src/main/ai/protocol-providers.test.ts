import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ net: {}, app: {}, session: { fromPartition: vi.fn(() => ({})) } }));

import { fetchModelsDevCatalogs, listModels, streamChat } from "./protocol";
import { toAnthropicMessages } from "./protocol-anthropic";
import { sanitizeGeminiSchema, toGeminiContents } from "./protocol-gemini";
import type { HopResult, RequestOptions, RequestResult, Transport } from "../net/client";

function response(url: string, status = 200, headers: Record<string, string> = {}, chunks: string[] = []): RequestResult {
  return {
    url,
    status,
    headers,
    stream: Readable.from(chunks.map((chunk) => Buffer.from(chunk))),
    abort: () => {},
  };
}

function scripted(hops: Array<(url: URL, options: RequestOptions) => HopResult | Promise<HopResult>>): Transport {
  let index = 0;
  return async (url, options) => {
    const next = hops[Math.min(index, hops.length - 1)]!;
    index += 1;
    return next(url, options);
  };
}

function sse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

describe("Anthropic Messages 协议", () => {
  it("转换 system、图片、assistant tool_use 与 tool_result 配对", () => {
    const converted = toAnthropicMessages([
      { role: "system", content: "规则" },
      {
        role: "user",
        content: [
          { type: "text", text: "看图" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "search_nodes", arguments: "{\"name\":\"卡片\"}" } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "{\"ok\":true}" },
    ]);
    expect(converted.system).toBe("规则");
    expect(converted.messages).toHaveLength(3);
    expect(converted.messages[0]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "看图" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      ],
    });
    expect(converted.messages[1]).toMatchObject({
      role: "assistant",
      content: [{ type: "tool_use", id: "call_1", name: "search_nodes", input: { name: "卡片" } }],
    });
    expect(converted.messages[2]).toMatchObject({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call_1", content: "{\"ok\":true}" }],
    });
  });

  it("流式拼接思考、文本与 tool_use，并带正确请求头与工具 schema", async () => {
    let seenUrl = "";
    let seenOptions: RequestOptions | null = null;
    const chunks = [
      sse({
        type: "message_start",
        message: { usage: { input_tokens: 12, output_tokens: 0 } },
      }),
      sse({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
      sse({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "先检查" } }),
      sse({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      sse({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "好的" } }),
      sse({
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "toolu_1", name: "search_nodes" },
      }),
      sse({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\"name\":" } }),
      sse({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "\"卡片\"}" } }),
      sse({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } }),
      sse({ type: "message_stop" }),
    ];
    const deltas: Array<{ kind: string; text: string }> = [];
    const result = await streamChat({
      apiKey: "sk-ant-secret",
      model: "claude-test",
      providerId: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      maxOutput: 4096,
      userAgent: "Sqraft-Agent/0.1.7",
      messages: [
        { role: "system", content: "系统" },
        { role: "user", content: "你好" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "search_nodes", description: "搜索", parameters: { type: "object", properties: { name: { type: "string" } } } },
        },
      ],
      transport: scripted([
        (url, options) => {
          seenUrl = url.toString();
          seenOptions = options;
          return { kind: "response", result: response(url.toString(), 200, {}, chunks) };
        },
      ]),
      retryDelayMs: 0,
      onDelta: (delta) => deltas.push(delta),
    });
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(seenOptions!.headers).toMatchObject({
      "x-api-key": "sk-ant-secret",
      "anthropic-version": "2023-06-01",
      "User-Agent": "Sqraft-Agent/0.1.7",
    });
    const body = JSON.parse(seenOptions!.body as string);
    expect(body).toMatchObject({
      model: "claude-test",
      max_tokens: 4096,
      stream: true,
      system: "系统",
    });
    expect(body.tools).toEqual([
      {
        name: "search_nodes",
        description: "搜索",
        input_schema: { type: "object", properties: { name: { type: "string" } } },
      },
    ]);
    expect(result).toEqual({
      content: "好的",
      reasoning: "先检查",
      toolCalls: [
        { id: "toolu_1", type: "function", function: { name: "search_nodes", arguments: "{\"name\":\"卡片\"}" } },
      ],
      finishReason: "tool_calls",
      usage: { promptTokens: 12, completionTokens: 7 },
    });
    expect(deltas.map((delta) => `${delta.kind}:${delta.text}`)).toEqual(["reasoning:先检查", "text:好的"]);
  });

  it("列出 Anthropic 模型并带 x-api-key", async () => {
    let seenHeaders: Record<string, string> = {};
    const models = await listModels(
      {
        providerId: "anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "sk-ant",
      },
      {
        transport: scripted([
          (url, options) => {
            seenHeaders = options.headers ?? {};
            return {
              kind: "response",
              result: response(url.toString(), 200, {}, [
                JSON.stringify({ data: [{ id: "claude-a", display_name: "Claude A" }, { id: "claude-b" }] }),
              ]),
            };
          },
        ]),
      },
    );
    expect(seenHeaders["x-api-key"]).toBe("sk-ant");
    expect(models).toEqual([
      { id: "claude-a", name: "Claude A" },
      { id: "claude-b", name: "claude-b" },
    ]);
  });
});

describe("Gemini generateContent 协议", () => {
  it("转换历史：图片、functionCall 与 functionResponse 对应名称", () => {
    const converted = toGeminiContents([
      { role: "system", content: "系统提示" },
      {
        role: "user",
        content: [
          { type: "text", text: "看图" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
        ],
      },
      {
        role: "assistant",
        content: "查一下",
        tool_calls: [{ id: "call_0", type: "function", function: { name: "search_nodes", arguments: "{\"name\":\"卡片\"}" } }],
      },
      { role: "tool", tool_call_id: "call_0", content: "{\"ok\":true}" },
    ]);
    expect(converted.system).toBe("系统提示");
    expect(converted.contents).toHaveLength(3);
    expect(converted.contents[0]).toEqual({
      role: "user",
      parts: [{ text: "看图" }, { inlineData: { mimeType: "image/jpeg", data: "BBBB" } }],
    });
    expect(converted.contents[1]).toEqual({
      role: "model",
      parts: [{ text: "查一下" }, { functionCall: { name: "search_nodes", args: { name: "卡片" } } }],
    });
    expect(converted.contents[2]).toEqual({
      role: "user",
      parts: [{ functionResponse: { name: "search_nodes", response: { ok: true } } }],
    });
  });

  it("裁掉 Gemini schema 不支持的关键字", () => {
    expect(
      sanitizeGeminiSchema({
        type: "object",
        additionalProperties: false,
        $schema: "http://json-schema.org/draft-07/schema#",
        properties: {
          name: { type: "string", additionalProperties: false },
          list: { type: "array", items: { type: "object", properties: { x: { type: "number" } } } },
        },
        required: ["name"],
      }),
    ).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
        list: { type: "array", items: { type: "object", properties: { x: { type: "number" } } } },
      },
      required: ["name"],
    });
  });

  it("请求 streamGenerateContent?alt=sse，解析 thought、functionCall 与 usage", async () => {
    let seenUrl = "";
    let seenOptions: RequestOptions | null = null;
    const chunks = [
      sse({
        candidates: [
          { content: { parts: [{ text: "先想", thought: true }] } },
        ],
      }),
      sse({
        candidates: [
          {
            content: {
              parts: [
                { text: "调用工具" },
                { functionCall: { name: "search_nodes", args: { name: "卡片" } } },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, thoughtsTokenCount: 2 },
      }),
    ];
    const deltas: Array<{ kind: string; text: string }> = [];
    const result = await streamChat({
      apiKey: "AIza-secret",
      model: "gemini-2.5-pro",
      providerId: "gemini",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      maxOutput: 2048,
      messages: [{ role: "user", content: "你好" }],
      tools: [
        {
          type: "function",
          function: {
            name: "search_nodes",
            description: "搜索",
            parameters: { type: "object", properties: { name: { type: "string" } }, additionalProperties: false },
          },
        },
      ],
      transport: scripted([
        (url, options) => {
          seenUrl = url.toString();
          seenOptions = options;
          return { kind: "response", result: response(url.toString(), 200, {}, chunks) };
        },
      ]),
      retryDelayMs: 0,
      onDelta: (delta) => deltas.push(delta),
    });
    expect(seenUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    expect(seenOptions!.headers).toMatchObject({ "x-goog-api-key": "AIza-secret" });
    const body = JSON.parse(seenOptions!.body as string);
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "你好" }] }]);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 2048 });
    expect(body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: "search_nodes",
            description: "搜索",
            parameters: { type: "object", properties: { name: { type: "string" } } },
          },
        ],
      },
    ]);
    expect(result).toEqual({
      content: "调用工具",
      reasoning: "先想",
      toolCalls: [
        { id: "call_0", type: "function", function: { name: "search_nodes", arguments: "{\"name\":\"卡片\"}" } },
      ],
      finishReason: "tool_calls",
      usage: { promptTokens: 9, completionTokens: 6 },
    });
    expect(deltas.map((delta) => `${delta.kind}:${delta.text}`)).toEqual([
      "reasoning:先想",
      "text:调用工具",
    ]);
  });

  it("列出 Gemini 模型：过滤非 generateContent 并去掉 models/ 前缀", async () => {
    const models = await listModels(
      {
        providerId: "gemini",
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiKey: "AIza",
      },
      {
        transport: scripted([
          (url) =>
            ({
              kind: "response",
              result: response(url.toString(), 200, {}, [
                JSON.stringify({
                  models: [
                    { name: "models/gemini-2.5-pro", displayName: "Gemini Pro", supportedGenerationMethods: ["generateContent"] },
                    { name: "models/text-embedding", displayName: "Embed", supportedGenerationMethods: ["embedContent"] },
                  ],
                }),
              ]),
            }),
        ]),
      },
    );
    expect(models).toEqual([{ id: "gemini-2.5-pro", name: "Gemini Pro" }]);
  });
});

describe("models.dev 多供应商目录", () => {
  it("一次请求按 providerId 映射提取各家能力", async () => {
    const raw = {
      openai: { models: { "gpt-x": { modalities: { input: ["text", "image"] }, tool_call: true, limit: { context: 1000, output: 500 } } } },
      google: { models: { "gemini-x": { modalities: { input: ["text"] }, tool_call: false, limit: { context: 2000, output: 600 } } } },
    };
    const catalogs = await fetchModelsDevCatalogs(
      { openai: "openai", gemini: "google" },
      {
        transport: scripted([
          (url) => ({ kind: "response", result: response(url.toString(), 200, {}, [JSON.stringify(raw)]) }),
        ]),
      },
    );
    expect(catalogs.openai?.["gpt-x"]).toEqual({ vision: true, toolCall: true, contextWindow: 1000, maxOutput: 500 });
    expect(catalogs.gemini?.["gemini-x"]).toEqual({ vision: false, toolCall: false, contextWindow: 2000, maxOutput: 600 });
  });
});
