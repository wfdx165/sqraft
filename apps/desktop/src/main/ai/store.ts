/**
 * AI 配置存储（`userData/ai.json` v2）：多供应商凭据与偏好。
 * 每个供应商的 Key 只存 safeStorage 密文；v1（OpenCode Go 单供应商）读取时自动迁移。
 * 纯函数 + 显式依赖，测试不依赖 Electron。
 */
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../files";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT } from "./protocol-core";

export interface CryptoPort {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

export interface StoredCustomModel {
  id: string;
  name: string;
  vision: boolean;
  toolCall: boolean;
  contextWindow: number;
  maxOutput: number;
}

export interface StoredCustomProvider {
  name: string;
  baseUrl: string;
  models: StoredCustomModel[];
}

export interface StoredProvider {
  id: string;
  keyCipher: string | null;
  lastModel: string | null;
  enabled: boolean;
  custom?: StoredCustomProvider;
}

export interface AiSelection {
  providerId: string;
  modelId: string;
}

export interface AiStoreDeps {
  file: string;
  crypto: CryptoPort;
  readFile?: (path: string) => Promise<string>;
  writeFile?: typeof writeFileAtomic;
  platform?: NodeJS.Platform;
}

export interface LoadedAiStore {
  providers: StoredProvider[];
  selected: AiSelection | null;
  noticeSeen: boolean;
  problem: "missing" | "corrupt" | "none";
  /** true = 从 v1 单供应商结构迁移而来 */
  migrated: boolean;
}

export interface SaveAiStoreInput {
  providers: Array<{
    id: string;
    key: string | null;
    lastModel: string | null;
    enabled: boolean;
    custom?: StoredCustomProvider;
  }>;
  selected: AiSelection | null;
  noticeSeen: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function parseSelection(raw: unknown): AiSelection | null {
  if (!isRecord(raw)) return null;
  const providerId = typeof raw.providerId === "string" ? raw.providerId.trim() : "";
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  if (!providerId || !modelId) return null;
  return { providerId, modelId };
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

export function parseCustomProvider(raw: unknown): StoredCustomProvider | null {
  if (!isRecord(raw)) return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  if (!name || !baseUrl) return null;
  const models: StoredCustomModel[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.models)) {
    for (const item of raw.models) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({
        id,
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
        vision: item.vision === true,
        toolCall: item.toolCall !== false,
        contextWindow: positiveNumber(item.contextWindow, DEFAULT_CONTEXT_WINDOW),
        maxOutput: positiveNumber(item.maxOutput, DEFAULT_MAX_OUTPUT),
      });
    }
  }
  return { name, baseUrl, models };
}

function parseProviders(raw: unknown, defaultEnabled: boolean): StoredProvider[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredProvider[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const keyCipher = typeof item.key === "string" && item.key ? item.key : null;
    const lastModel = typeof item.lastModel === "string" && item.lastModel.trim() ? item.lastModel.trim() : null;
    // v3 缺省为未启用；v2 缺省沿用旧版的已启用行为，避免升级后已有配置突然失效
    const enabled = typeof item.enabled === "boolean" ? item.enabled : defaultEnabled;
    const custom = parseCustomProvider(item.custom) ?? undefined;
    out.push({ id, keyCipher, lastModel, enabled, ...(custom ? { custom } : {}) });
  }
  return out;
}

/**
 * 读取 v1/v2/v3 文件结构：v1 迁移为 OpenCode Go 供应商；
 * v2 缺省启用（保留升级前行为），v3 缺省未启用（新供应商必须显式开启）。
 */
export function parseAiFile(raw: unknown): LoadedAiStore | null {
  if (!isRecord(raw)) return null;
  if (raw.version === 1) {
    const keyCipher = typeof raw.key === "string" && raw.key ? raw.key : null;
    const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : null;
    const noticeSeen = raw.noticeSeen === true;
    const providers: StoredProvider[] = keyCipher || model
      ? [{ id: "opencode-go", keyCipher, lastModel: model, enabled: true }]
      : [];
    return {
      providers,
      selected: keyCipher && model ? { providerId: "opencode-go", modelId: model } : null,
      noticeSeen,
      problem: "none",
      migrated: true,
    };
  }
  if (raw.version === 2) {
    return {
      providers: parseProviders(raw.providers, true),
      selected: parseSelection(raw.selected),
      noticeSeen: raw.noticeSeen === true,
      problem: "none",
      migrated: true,
    };
  }
  if (raw.version !== 3) return null;
  return {
    providers: parseProviders(raw.providers, false),
    selected: parseSelection(raw.selected),
    noticeSeen: raw.noticeSeen === true,
    problem: "none",
    migrated: false,
  };
}

/** 读取密文（不在这里解密，让 service 决定不可解密时怎么展示）。 */
export async function loadAiStore(deps: AiStoreDeps): Promise<LoadedAiStore> {
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  let text: string;
  try {
    text = await read(deps.file);
  } catch (error) {
    return {
      providers: [],
      selected: null,
      noticeSeen: false,
      problem: isMissing(error) ? "missing" : "corrupt",
      migrated: false,
    };
  }
  try {
    const parsed = parseAiFile(JSON.parse(text));
    if (!parsed) {
      return { providers: [], selected: null, noticeSeen: false, problem: "corrupt", migrated: false };
    }
    return parsed;
  } catch {
    return { providers: [], selected: null, noticeSeen: false, problem: "corrupt", migrated: false };
  }
}

export function decryptKey(deps: AiStoreDeps, cipher: string | null): string | null {
  if (!cipher) return null;
  if (!deps.crypto.isEncryptionAvailable()) return null;
  try {
    const key = deps.crypto.decryptString(Buffer.from(cipher, "base64"));
    return key || null;
  } catch {
    return null;
  }
}

export async function saveAiStore(deps: AiStoreDeps, input: SaveAiStoreInput): Promise<void> {
  const providers: Array<Record<string, unknown>> = [];
  for (const provider of input.providers) {
    const data: Record<string, unknown> = { id: provider.id };
    if (provider.key) {
      if (!deps.crypto.isEncryptionAvailable()) throw new Error("safeStorage unavailable");
      data.key = deps.crypto.encryptString(provider.key).toString("base64");
    }
    if (provider.lastModel) data.lastModel = provider.lastModel;
    data.enabled = provider.enabled === true;
    if (provider.custom) data.custom = provider.custom;
    providers.push(data);
  }
  const data: Record<string, unknown> = { version: 3, providers };
  if (input.selected) data.selected = input.selected;
  if (input.noticeSeen) data.noticeSeen = true;
  const write = deps.writeFile ?? writeFileAtomic;
  const mode = (deps.platform ?? process.platform) === "win32" ? undefined : 0o600;
  await write(deps.file, new TextEncoder().encode(JSON.stringify(data, null, 2)), { mode });
}

/** `sk-…abcd`：保留前 3 后 4；短的整串掩掉。 */
export function maskKey(key: string | null): string | null {
  if (!key) return null;
  if (key.length <= 7) return "••••";
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}
