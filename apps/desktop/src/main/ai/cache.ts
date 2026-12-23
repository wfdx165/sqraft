/**
 * 模型列表与 models.dev 能力缓存（`userData/ai-cache.json` v2，按供应商分开）。
 * 只存公开目录信息，不含任何文档/对话/密钥；24 小时有效。
 * v1（OpenCode Go）缓存读取时自动迁移。
 */
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../files";
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT,
  type ApiModelSummary,
  type CatalogModel,
  type ProviderCatalog,
} from "./protocol-core";

export interface ProviderCache {
  fetchedAt: number;
  models: ApiModelSummary[];
  catalog: ProviderCatalog;
}

export interface AiCatalogCache {
  providers: Record<string, ProviderCache>;
}

export interface AiCacheDeps {
  file: string;
  readFile?: (path: string) => Promise<string>;
  writeFile?: typeof writeFileAtomic;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseModels(raw: unknown): ApiModelSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ApiModelSummary[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()) continue;
    const id = item.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id });
  }
  return out;
}

function parseCatalog(raw: unknown): ProviderCatalog {
  if (!isRecord(raw)) return {};
  const out: ProviderCatalog = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const model: CatalogModel = {
      vision: value.vision === true,
      toolCall: typeof value.toolCall === "boolean" ? value.toolCall : null,
      contextWindow:
        typeof value.contextWindow === "number" && Number.isFinite(value.contextWindow) && value.contextWindow > 0
          ? Math.round(value.contextWindow)
          : DEFAULT_CONTEXT_WINDOW,
      maxOutput:
        typeof value.maxOutput === "number" && Number.isFinite(value.maxOutput) && value.maxOutput > 0
          ? Math.round(value.maxOutput)
          : DEFAULT_MAX_OUTPUT,
    };
    out[id] = model;
  }
  return out;
}

function parseProviderCache(raw: unknown): ProviderCache | null {
  if (!isRecord(raw) || typeof raw.fetchedAt !== "number" || !Number.isFinite(raw.fetchedAt)) return null;
  return {
    fetchedAt: raw.fetchedAt,
    models: parseModels(raw.models),
    catalog: parseCatalog(raw.catalog),
  };
}

export function parseAiCache(raw: unknown): AiCatalogCache | null {
  if (!isRecord(raw)) return null;
  if (raw.version === 1) {
    const legacy = parseProviderCache(raw);
    if (!legacy) return null;
    return { providers: { "opencode-go": legacy } };
  }
  if (raw.version !== 2 || !isRecord(raw.providers)) return null;
  const providers: Record<string, ProviderCache> = {};
  for (const [id, value] of Object.entries(raw.providers)) {
    const parsed = parseProviderCache(value);
    if (parsed) providers[id] = parsed;
  }
  return { providers };
}

export async function loadAiCache(deps: AiCacheDeps): Promise<AiCatalogCache | null> {
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  try {
    const text = await read(deps.file);
    return parseAiCache(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function saveAiCache(deps: AiCacheDeps, cache: AiCatalogCache): Promise<void> {
  const write = deps.writeFile ?? writeFileAtomic;
  const data = { version: 2, providers: cache.providers };
  await write(deps.file, new TextEncoder().encode(JSON.stringify(data)));
}
