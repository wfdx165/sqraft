import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAiCache, parseAiCache, saveAiCache } from "./cache";

describe("AI 模型缓存", () => {
  it("保存后读取保持一致，字段坏值被夹回默认", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sqraft-ai-cache-"));
    const file = join(dir, "ai-cache.json");
    await saveAiCache(
      { file },
      {
        providers: {
          "opencode-go": {
            fetchedAt: 123,
            models: [{ id: "m1", name: "Model 1" }],
            catalog: { m1: { vision: true, toolCall: true, contextWindow: 100000, maxOutput: 9000 } },
          },
        },
      },
    );
    const loaded = await loadAiCache({ file });
    expect(loaded).toEqual({
      providers: {
        "opencode-go": {
          fetchedAt: 123,
          models: [{ id: "m1", name: "Model 1" }],
          catalog: { m1: { vision: true, toolCall: true, contextWindow: 100000, maxOutput: 9000 } },
        },
      },
    });
    expect(JSON.parse(await readFile(file, "utf8")).version).toBe(2);
  });

  it("v1 缓存迁移为 opencode-go 供应商", () => {
    expect(
      parseAiCache({
        version: 1,
        fetchedAt: 1,
        models: [{ id: "a", name: "A" }],
        catalog: { a: { vision: true, toolCall: true, contextWindow: 1, maxOutput: 1 } },
      }),
    ).toEqual({
      providers: {
        "opencode-go": {
          fetchedAt: 1,
          models: [{ id: "a", name: "A" }],
          catalog: { a: { vision: true, toolCall: true, contextWindow: 1, maxOutput: 1 } },
        },
      },
    });
  });

  it("坏形状回退 null / 空目录", () => {
    expect(parseAiCache({ version: 2 })).toBeNull();
    expect(parseAiCache({ version: 3, providers: {} })).toBeNull();
    expect(
      parseAiCache({
        version: 2,
        providers: {
          openai: {
            fetchedAt: 1,
            models: [{ id: "a", name: 2 }, { id: "", name: "x" }],
            catalog: { a: { vision: "yes", toolCall: true, contextWindow: -1, maxOutput: 0 } },
          },
          bad: { fetchedAt: "no", models: [], catalog: {} },
        },
      }),
    ).toEqual({
      providers: {
        openai: {
          fetchedAt: 1,
          models: [{ id: "a", name: "a" }],
          catalog: { a: { vision: false, toolCall: true, contextWindow: 131072, maxOutput: 8192 } },
        },
      },
    });
  });
});
