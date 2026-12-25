import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const listModels = vi.fn();
  const fetchModelsDevCatalogs = vi.fn();
  const streamChat = vi.fn();
  const clipboardWriteText = vi.fn();
  const state = {
    dir: "",
    cryptoAvailable: true,
    windows: [] as Array<{ isDestroyed: () => boolean; webContents: { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean } }>,
  };
  return { handlers, listeners, listModels, fetchModelsDevCatalogs, streamChat, state, clipboardWriteText };
});

vi.mock("electron", () => ({
  net: {},
  clipboard: { writeText: hoisted.clipboardWriteText },
  app: {
    getPath: () => hoisted.state.dir,
    getVersion: () => "0.1.7",
  },
  BrowserWindow: {
    getAllWindows: () => hoisted.state.windows,
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => hoisted.handlers.set(channel, fn),
    on: (channel: string, fn: (...args: unknown[]) => unknown) => hoisted.listeners.set(channel, fn),
  },
  safeStorage: {
    isEncryptionAvailable: () => hoisted.state.cryptoAvailable,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`),
    decryptString: (cipher: Buffer) => {
      const text = cipher.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad cipher");
      return text.slice(4);
    },
  },
  session: { fromPartition: vi.fn(() => ({})) },
}));

vi.mock("./protocol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./protocol")>();
  return {
    ...actual,
    listModels: hoisted.listModels,
    fetchModelsDevCatalogs: hoisted.fetchModelsDevCatalogs,
    streamChat: hoisted.streamChat,
  };
});

import { CHANNELS, type AiActionResult, type AiState } from "../../shared/ipc";
import { AiProtocolError } from "./protocol-core";
import { buildAiState, initAi, registerAiChannels } from "./service";
import { loadAiCache, saveAiCache } from "./cache";
import { loadAiStore } from "./store";

function call<T>(channel: string, ...args: unknown[]): Promise<T> | T {
  const handler = hoisted.handlers.get(channel);
  if (!handler) throw new Error(`missing handler ${channel}`);
  return handler({}, ...args) as Promise<T> | T;
}

function setDir(dir: string): void {
  hoisted.state.dir = dir;
}

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sqraft-ai-service-"));
  setDir(dir);
  return dir;
}

beforeEach(async () => {
  hoisted.listModels.mockReset();
  hoisted.fetchModelsDevCatalogs.mockReset();
  hoisted.streamChat.mockReset();
  hoisted.clipboardWriteText.mockReset();
  hoisted.state.cryptoAvailable = true;
  hoisted.state.windows = [];
  hoisted.fetchModelsDevCatalogs.mockResolvedValue({});
  registerAiChannels();
  await freshDir();
});

describe("AI 主进程服务：多供应商", () => {
  it("v1 OpenCode Go 配置自动迁移为 v2 多供应商状态", async () => {
    const dir = await freshDir();
    const keyCipher = Buffer.from("enc:sk-old-secret").toString("base64");
    await writeFile(
      join(dir, "ai.json"),
      JSON.stringify({ version: 1, key: keyCipher, model: "m1", noticeSeen: true }),
    );
    await saveAiCache(
      { file: join(dir, "ai-cache.json") },
      {
        providers: {
          "opencode-go": {
            fetchedAt: 1,
            models: [{ id: "m1", name: "M1" }],
            catalog: { m1: { vision: true, toolCall: true, contextWindow: 1000, maxOutput: 500 } },
          },
        },
      },
    );
    await initAi();
    const state = buildAiState();
    const opencode = state.providers.find((provider) => provider.id === "opencode-go")!;
    expect(opencode).toMatchObject({ enabled: true, configured: true, keyMask: "sk-…cret", selectedModel: "m1" });
    expect(opencode.models[0]).toMatchObject({
      key: "opencode-go::m1",
      providerId: "opencode-go",
      providerName: "OpenCode Go",
      vision: true,
    });
    expect(state.selectedModel).toBe("opencode-go::m1");
    expect(state.providers.map((provider) => provider.id)).toEqual([
      "opencode-go",
      "openai",
      "anthropic",
      "gemini",
      "deepseek",
      "openrouter",
    ]);
    const persisted = JSON.parse(await readFile(join(dir, "ai.json"), "utf8"));
    expect(persisted.version).toBe(3);
    expect(persisted.providers[0]).toMatchObject({ id: "opencode-go", lastModel: "m1", enabled: true });
  });

  it("官方供应商保存 Key：校验并缓存模型；失败不覆盖旧 Key", async () => {
    await initAi();
    hoisted.listModels.mockResolvedValue([
      { id: "gpt-a", name: "GPT A" },
      { id: "no-tool", name: "No Tool" },
    ]);
    hoisted.fetchModelsDevCatalogs.mockResolvedValue({
      openai: {
        "gpt-a": { vision: true, toolCall: true, contextWindow: 10000, maxOutput: 1000 },
        "no-tool": { vision: false, toolCall: false, contextWindow: 10000, maxOutput: 1000 },
      },
    });
    const saved = await call<AiActionResult>(CHANNELS.aiSaveKey, "openai", "sk-openai-secret");
    expect(saved.ok).toBe(true);
    expect(saved.modelCount).toBe(2);
    expect(hoisted.listModels).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "openai",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai-secret",
        policy: expect.any(Function),
      }),
      expect.any(Object),
    );
    expect(saved.state.selectedModel).toBeNull();
    expect(saved.state.providers.find((provider) => provider.id === "openai")).toMatchObject({
      enabled: false,
      configured: true,
      keyMask: "sk-…cret",
      fetchedAt: expect.any(Number),
    });
    expect(saved.state.models).toEqual([]);
    const disk = await readFile(join(hoisted.state.dir, "ai.json"), "utf8");
    expect(disk).not.toContain("sk-openai-secret");
    expect(await loadAiCache({ file: join(hoisted.state.dir, "ai-cache.json") })).toMatchObject({
      providers: { openai: { models: [{ id: "gpt-a" }, { id: "no-tool" }] } },
    });

    hoisted.listModels.mockRejectedValue(new AiProtocolError("auth", 401, "bad key", false));
    const failed = await call<AiActionResult>(CHANNELS.aiSaveKey, "openai", "sk-wrong");
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe("auth");
    expect(buildAiState().providers.find((provider) => provider.id === "openai")?.keyMask).toBe("sk-…cret");
  });

  it("复制已保存的 Key：主进程直接写剪贴板，明文不返回渲染层", async () => {
    await initAi();
    hoisted.listModels.mockResolvedValue([{ id: "gpt-a", name: "GPT A" }]);
    hoisted.fetchModelsDevCatalogs.mockResolvedValue({
      openai: { "gpt-a": { vision: false, toolCall: true, contextWindow: 10000, maxOutput: 1000 } },
    });
    const saved = await call<AiActionResult>(CHANNELS.aiSaveKey, "openai", "sk-copy-secret");
    expect(saved.ok).toBe(true);
    hoisted.clipboardWriteText.mockClear();
    const copied = await call<AiActionResult>(CHANNELS.aiCopyKey, "openai");
    expect(copied.ok).toBe(true);
    expect(hoisted.clipboardWriteText).toHaveBeenCalledWith("sk-copy-secret");
    expect(JSON.stringify(copied)).not.toContain("sk-copy-secret");
    const missing = await call<AiActionResult>(CHANNELS.aiCopyKey, "anthropic");
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("notConfigured");
    expect(hoisted.clipboardWriteText).toHaveBeenCalledTimes(1);
    const unknown = await call<AiActionResult>(CHANNELS.aiCopyKey, "nope");
    expect(unknown.ok).toBe(false);
  });

  it("供应商启用 / 禁用：禁用保留 Key 与缓存，但不进入模型列表且请求返回 disabled", async () => {
    await initAi();
    hoisted.listModels.mockResolvedValue([{ id: "gpt-a", name: "GPT A" }]);
    hoisted.fetchModelsDevCatalogs.mockResolvedValue({
      openai: { "gpt-a": { vision: false, toolCall: true, contextWindow: 10000, maxOutput: 1000 } },
    });
    const saved = await call<AiActionResult>(CHANNELS.aiSaveKey, "openai", "sk-openai-secret");
    expect(saved.ok).toBe(true);
    expect(saved.state.providers.find((provider) => provider.id === "openai")?.enabled).toBe(false);
    const on = await call<AiActionResult>(CHANNELS.aiSetProviderEnabled, "openai", true);
    expect(on.ok).toBe(true);
    await call(CHANNELS.aiSetModel, "openai::gpt-a");
    expect(buildAiState().selectedModel).toBe("openai::gpt-a");

    const disabled = await call<AiActionResult>(CHANNELS.aiSetProviderEnabled, "openai", false);
    expect(disabled.ok).toBe(true);
    const offState = buildAiState();
    const offProvider = offState.providers.find((provider) => provider.id === "openai")!;
    expect(offProvider).toMatchObject({ enabled: false, configured: true, keyMask: "sk-…cret" });
    expect(offProvider.models).toHaveLength(1);
    expect(offState.models.some((model) => model.providerId === "openai")).toBe(false);
    expect(offState.selectedModel).toBeNull();
    expect(offState.configured).toBe(false);

    const chat = await call<{ ok: boolean; code?: string }>(CHANNELS.aiChat, {
      id: "run-disabled",
      sessionId: "sqraft_session_disabled",
      providerId: "openai",
      model: "gpt-a",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
    });
    expect(chat).toMatchObject({ ok: false, code: "disabled" });

    const enabled = await call<AiActionResult>(CHANNELS.aiSetProviderEnabled, "openai", true);
    expect(enabled.ok).toBe(true);
    const onState = buildAiState();
    expect(onState.providers.find((provider) => provider.id === "openai")).toMatchObject({
      enabled: true,
      configured: true,
      keyMask: "sk-…cret",
    });
    expect(onState.models.some((model) => model.providerId === "openai")).toBe(true);
    expect(onState.selectedModel).toBeNull();
    expect(JSON.parse(await readFile(join(hoisted.state.dir, "ai.json"), "utf8")).providers[0]).toMatchObject({
      id: "openai",
    });
  });

  it("自定义供应商：可新建、自动合并 /models、按当前模型能力聊天、清除 Key 与删除", async () => {
    await initAi();
    hoisted.listModels.mockResolvedValue([{ id: "server-model", name: "Server Model" }]);
    const saved = await call<AiActionResult>(CHANNELS.aiSaveCustom, {
      id: null,
      name: "公司网关",
      baseUrl: "http://127.0.0.1:11434/v1/",
      apiKey: "",
      models: [
        {
          id: "manual-model",
          name: "Manual",
          vision: true,
          toolCall: true,
          contextWindow: 32768,
          maxOutput: 4096,
        },
      ],
      autoFetch: true,
    });
    expect(saved.ok).toBe(true);
    expect(saved.providerId).toMatch(/^custom_/);
    expect(saved.modelCount).toBe(2);
    expect(saved.state.providers.find((item) => item.id === saved.providerId)?.enabled).toBe(false);
    expect(hoisted.listModels).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        policy: expect.any(Function),
      }),
      expect.any(Object),
    );
    const provider = saved.state.providers.find((item) => item.id === saved.providerId)!;
    expect(provider).toMatchObject({
      official: false,
      configured: true,
      name: "公司网关",
      baseUrl: "http://127.0.0.1:11434/v1",
      keyMask: null,
    });
    expect(provider.models.find((model) => model.id === "manual-model")).toMatchObject({
      vision: true,
      contextWindow: 32768,
      maxOutput: 4096,
      providerName: "公司网关",
    });
    expect(provider.models.find((model) => model.id === "server-model")).toMatchObject({
      vision: false,
      toolCall: true,
      contextWindow: 131072,
      maxOutput: 8192,
    });

    const enabled = await call<AiActionResult>(CHANNELS.aiSetProviderEnabled, saved.providerId, true);
    expect(enabled.ok).toBe(true);
    const modelKey = `${saved.providerId}::server-model`;
    const selected = (await call<AiState>(CHANNELS.aiSetModel, modelKey)) as AiState;
    expect(selected.selectedModel).toBe(modelKey);

    hoisted.streamChat.mockResolvedValue({
      content: "ok",
      reasoning: "",
      toolCalls: [],
      finishReason: "stop",
      usage: null,
    });
    const chat = await call<{ ok: boolean }>(CHANNELS.aiChat, {
      id: "run-1",
      sessionId: "sqraft_session_1",
      providerId: saved.providerId,
      model: "server-model",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
    });
    expect(chat.ok).toBe(true);
    expect(hoisted.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: saved.providerId,
        protocol: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "server-model",
        maxOutput: 8192,
        policy: expect.any(Function),
      }),
    );

    // 自定义供应商未填 Key 仍可聊天；清除 Key 保留配置，删除才移除
    const cleared = await call<AiActionResult>(CHANNELS.aiClearKey, saved.providerId);
    expect(cleared.ok).toBe(true);
    expect(buildAiState().providers.some((item) => item.id === saved.providerId)).toBe(true);
    const deleted = await call<AiActionResult>(CHANNELS.aiDeleteProvider, saved.providerId);
    expect(deleted.ok).toBe(true);
    expect(buildAiState().providers.some((item) => item.id === saved.providerId)).toBe(false);
    expect((await loadAiStore({ file: join(hoisted.state.dir, "ai.json"), crypto: { isEncryptionAvailable: () => true, encryptString: (x) => Buffer.from(x), decryptString: (x) => x.toString() } })).providers).toEqual([]);
  });

  it("fetchModels 允许任意 HTTP 地址并校验 URL；Anthropic 聊天路由走对应协议", async () => {
    await initAi();
    hoisted.listModels.mockResolvedValue([{ id: "local", name: "Local" }]);
    const discovered = await call<{ ok: boolean; models: Array<{ id: string }> }>(CHANNELS.aiFetchModels, {
      providerId: null,
      baseUrl: "http://192.168.1.20:8080/v1",
      apiKey: "secret",
    });
    expect(discovered.ok).toBe(true);
    expect(discovered.models).toEqual([{ id: "local", name: "Local" }]);
    expect(hoisted.listModels).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: "http://192.168.1.20:8080/v1", apiKey: "secret" }),
      expect.any(Object),
    );
    const invalid = await call<{ ok: boolean; code: string }>(CHANNELS.aiFetchModels, {
      providerId: null,
      baseUrl: "ftp://bad",
    });
    expect(invalid).toMatchObject({ ok: false, code: "badRequest" });

    hoisted.listModels.mockResolvedValue([{ id: "claude-a", name: "Claude A" }]);
    hoisted.fetchModelsDevCatalogs.mockResolvedValue({
      anthropic: { "claude-a": { vision: true, toolCall: true, contextWindow: 200000, maxOutput: 16000 } },
    });
    const saved = await call<AiActionResult>(CHANNELS.aiSaveKey, "anthropic", "sk-ant");
    expect(saved.ok).toBe(true);
    expect(saved.state.providers.find((provider) => provider.id === "anthropic")?.enabled).toBe(false);
    await call(CHANNELS.aiSetProviderEnabled, "anthropic", true);
    await call(CHANNELS.aiSetModel, "anthropic::claude-a");
    hoisted.streamChat.mockResolvedValue({
      content: "done",
      reasoning: "",
      toolCalls: [],
      finishReason: "stop",
      usage: null,
    });
    const chat = await call<{ ok: boolean }>(CHANNELS.aiChat, {
      id: "run-2",
      sessionId: "sqraft_session_2",
      providerId: "anthropic",
      model: "claude-a",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
    });
    expect(chat.ok).toBe(true);
    expect(hoisted.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "sk-ant",
        maxOutput: 16000,
      }),
    );
  });
});
