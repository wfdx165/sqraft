import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decryptKey, loadAiStore, maskKey, parseAiFile, saveAiStore, type AiStoreDeps } from "./store";

function fakeDeps(file: string): AiStoreDeps {
  return {
    file,
    platform: "darwin",
    crypto: {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`enc:${plain}`),
      decryptString: (cipher) => {
        const text = cipher.toString("utf8");
        if (!text.startsWith("enc:")) throw new Error("bad cipher");
        return text.slice(4);
      },
    },
  };
}

describe("AI 凭据存储", () => {
  it("掩码保留前 3 后 4，短 Key 全掩", () => {
    expect(maskKey("sk-1234567890abcd")).toBe("sk-…abcd");
    expect(maskKey("short")).toBe("••••");
    expect(maskKey(null)).toBeNull();
  });

  it("多供应商保存后磁盘只有密文，读取能解密出原 Key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sqraft-ai-"));
    const file = join(dir, "ai.json");
    const deps = fakeDeps(file);
    await saveAiStore(deps, {
      providers: [
        { id: "opencode-go", key: "sk-secret-123456", lastModel: "deepseek-v4.1-flash", enabled: true },
        {
          id: "custom_a",
          key: "sk-custom-999",
          lastModel: "local-model",
          enabled: false,
          custom: {
            name: "Local",
            baseUrl: "http://127.0.0.1:11434/v1",
            models: [{ id: "local-model", name: "Local", vision: false, toolCall: true, contextWindow: 128000, maxOutput: 8000 }],
          },
        },
      ],
      selected: { providerId: "opencode-go", modelId: "deepseek-v4.1-flash" },
      noticeSeen: true,
    });
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain("sk-secret-123456");
    expect(raw).not.toContain("sk-custom-999");
    expect(JSON.parse(raw).version).toBe(3);
    const loaded = await loadAiStore(deps);
    expect(loaded).toMatchObject({
      noticeSeen: true,
      problem: "none",
      selected: { providerId: "opencode-go", modelId: "deepseek-v4.1-flash" },
    });
    expect(loaded.providers[0]!.enabled).toBe(true);
    expect(loaded.providers[1]!.enabled).toBe(false);
    expect(decryptKey(deps, loaded.providers[0]!.keyCipher)).toBe("sk-secret-123456");
    expect(loaded.providers[1]!.custom?.baseUrl).toBe("http://127.0.0.1:11434/v1");
  });

  it("v1 单供应商文件自动迁移为 OpenCode Go", () => {
    expect(
      parseAiFile({ version: 1, key: "cipher", model: "deepseek-v4.1-flash", noticeSeen: true }),
    ).toEqual({
      providers: [{ id: "opencode-go", keyCipher: "cipher", lastModel: "deepseek-v4.1-flash", enabled: true }],
      selected: { providerId: "opencode-go", modelId: "deepseek-v4.1-flash" },
      noticeSeen: true,
      problem: "none",
      migrated: true,
    });
  });

  it("v2 迁移保留已有供应商启用状态，v3 缺省未启用", () => {
    expect(
      parseAiFile({
        version: 2,
        providers: [
          { id: "opencode-go", key: "cipher" },
          { id: "custom_a", enabled: false, custom: { name: "Local", baseUrl: "http://127.0.0.1:11434/v1", models: [] } },
        ],
      }),
    ).toMatchObject({
      migrated: true,
      providers: [
        { id: "opencode-go", enabled: true },
        { id: "custom_a", enabled: false },
      ],
    });
    expect(
      parseAiFile({
        version: 3,
        providers: [
          { id: "opencode-go", key: "cipher" },
          { id: "openai", enabled: true },
        ],
      }),
    ).toMatchObject({
      migrated: false,
      providers: [
        { id: "opencode-go", enabled: false },
        { id: "openai", enabled: true },
      ],
    });
  });

  it("损坏文件回退空状态，不抛异常", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sqraft-ai-"));
    const loaded = await loadAiStore({ ...fakeDeps(join(dir, "missing.json")) });
    expect(loaded).toMatchObject({ providers: [], selected: null, noticeSeen: false, problem: "missing" });
    expect(parseAiFile({ version: 4 })).toBeNull();
    expect(parseAiFile({ version: 1, key: 3, model: "", noticeSeen: "yes" })).toEqual({
      providers: [],
      selected: null,
      noticeSeen: false,
      problem: "none",
      migrated: true,
    });
  });

  it("没有密钥与自定义供应商时也显式写入启用状态", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sqraft-ai-"));
    const file = join(dir, "ai.json");
    await saveAiStore(fakeDeps(file), {
      providers: [{ id: "opencode-go", key: null, lastModel: null, enabled: false }],
      selected: null,
      noticeSeen: false,
    });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 3,
      providers: [{ id: "opencode-go", enabled: false }],
    });
  });
});
