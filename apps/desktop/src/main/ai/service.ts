/**
 * 内置 Agent 主进程服务：多供应商凭据、模型目录缓存、流式对话 IPC。
 *
 * - 每个供应商的 Key 只在主进程内存与 safeStorage 密文中；
 * - 对话请求全部经 main/ai/protocol.ts → main/net/client.ts；
 * - 官方供应商固定官方 Base URL 与域名策略；自定义供应商允许任意 http/https Base URL；
 * - 日志只记元数据（供应商 / 模型名 / 耗时 / tokens / 工具数 / 错误码），绝不记正文、Key、图片。
 */
import { app, BrowserWindow, clipboard, ipcMain, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  CHANNELS,
  aiModelKey,
  type AiActionResult,
  type AiChatRequest,
  type AiChatResult,
  type AiCustomProviderInput,
  type AiDiscoverModelsInput,
  type AiErrorCode,
  type AiModelInfo,
  type AiModelsResult,
  type AiProviderProtocol,
  type AiProviderState,
  type AiState,
} from "../../shared/ipc";
import { logApp } from "../mcp/log";
import { loadAiCache, saveAiCache, type AiCatalogCache, type ProviderCache } from "./cache";
import { registerAiFileChannels } from "./files";
import { shutdownAttachmentWorker } from "./attachment-service";
import {
  AiProtocolError,
  CATALOG_TTL_MS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT,
  fetchModelsDevCatalogs,
  listModels,
  mergeModels,
  streamChat,
  type AiEndpoint,
  type ApiModelSummary,
  type ProviderCatalog,
} from "./protocol";
import {
  OFFICIAL_PROVIDERS,
  customProviderPolicy,
  officialProviderDef,
  officialProviderPolicy,
} from "./providers";
import {
  decryptKey,
  loadAiStore,
  maskKey,
  saveAiStore,
  type AiSelection,
  type AiStoreDeps,
  type StoredCustomModel,
  type StoredCustomProvider,
} from "./store";

interface RuntimeProvider {
  id: string;
  key: string | null;
  lastModel: string | null;
  enabled: boolean;
  custom?: StoredCustomProvider;
}

const runtime = new Map<string, RuntimeProvider>();
let selected: AiSelection | null = null;
let noticeSeen = false;
let cache: AiCatalogCache = { providers: {} };
let refreshing: Promise<void> | null = null;
let generation = 0;
const activeChats = new Map<
  string,
  { controller: AbortController; sender: Electron.WebContents; providerId: string }
>();

function cryptoPort() {
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plain: string) => safeStorage.encryptString(plain),
    decryptString: (cipher: Buffer) => safeStorage.decryptString(cipher),
  };
}

function storeDeps(): AiStoreDeps {
  return { file: join(app.getPath("userData"), "ai.json"), crypto: cryptoPort() };
}

function cacheDeps() {
  return { file: join(app.getPath("userData"), "ai-cache.json") };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** OpenCode Go 要求在 User-Agent 里自报客户端身份；其余供应商也带上同一标识。 */
function agentUserAgent(): string {
  return `Sqraft-Agent/${app.getVersion()}`;
}

const SESSION_ID_RE = /^[\x21-\x7e]{1,160}$/;

function errorCodeOf(error: unknown): { code: AiErrorCode; status: number | null; detail: string | null } {
  if (error instanceof AiProtocolError) {
    return { code: error.code, status: error.status, detail: error.detail };
  }
  return { code: "unknown", status: null, detail: null };
}

function normalizeBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname) return null;
  } catch {
    return null;
  }
  return text.replace(/\/+$/, "");
}

function customModelInfo(providerId: string, providerName: string, model: StoredCustomModel): AiModelInfo {
  return {
    key: aiModelKey(providerId, model.id),
    providerId,
    providerName,
    id: model.id,
    name: model.name || model.id,
    vision: model.vision === true,
    toolCall: model.toolCall !== false,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
  };
}

function modelsForProvider(providerId: string): AiModelInfo[] {
  const def = officialProviderDef(providerId);
  if (def) {
    const rp = runtime.get(providerId);
    if (!rp?.key) return [];
    const providerCache = cache.providers[providerId];
    if (!providerCache) return [];
    return mergeModels(providerCache.models, providerCache.catalog, { id: def.id, name: def.name });
  }
  const rp = runtime.get(providerId);
  if (!rp?.custom) return [];
  return rp.custom.models
    .map((model) => customModelInfo(providerId, rp.custom!.name, model))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function providerState(providerId: string): AiProviderState {
  const def = officialProviderDef(providerId);
  const rp = runtime.get(providerId);
  const models = modelsForProvider(providerId);
  const lastModel =
    rp?.lastModel && models.some((model) => model.id === rp.lastModel && model.toolCall !== false)
      ? rp.lastModel
      : null;
  if (def) {
    return {
      id: def.id,
      name: def.name,
      protocol: def.protocol,
      baseUrl: def.baseUrl,
      official: true,
      enabled: rp?.enabled === true,
      configured: Boolean(rp?.key),
      keyMask: maskKey(rp?.key ?? null),
      models,
      selectedModel: lastModel,
      fetchedAt: cache.providers[def.id]?.fetchedAt ?? null,
    };
  }
  const custom = rp?.custom;
  return {
    id: providerId,
    name: custom?.name ?? providerId,
    protocol: "openai",
    baseUrl: custom?.baseUrl ?? "",
    official: false,
    enabled: rp?.enabled === true,
    configured: Boolean(custom),
    keyMask: maskKey(rp?.key ?? null),
    models,
    selectedModel: lastModel,
    fetchedAt: null,
  };
}

export function buildAiState(): AiState {
  const providers: AiProviderState[] = OFFICIAL_PROVIDERS.map((def) => providerState(def.id));
  for (const id of runtime.keys()) {
    if (officialProviderDef(id)) continue;
    providers.push(providerState(id));
  }
  const models = providers.filter((provider) => provider.enabled).flatMap((provider) => provider.models);
  const selectedKey = selected
    ? models.find(
        (model) =>
          model.providerId === selected!.providerId &&
          model.id === selected!.modelId &&
          model.toolCall !== false,
      )?.key ?? null
    : null;
  return {
    configured: providers.some((provider) => provider.enabled && provider.configured),
    providers,
    models,
    selectedModel: selectedKey,
    noticeSeen,
  };
}

function broadcastState(): void {
  const state = buildAiState();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CHANNELS.aiStateChanged, state);
  }
}

function storeSnapshot(
  providers: Map<string, RuntimeProvider> = runtime,
  selection: AiSelection | null = selected,
  notice: boolean = noticeSeen,
) {
  return {
    providers: [...providers.values()].map((provider) => ({
      id: provider.id,
      key: provider.key,
      lastModel: provider.lastModel,
      enabled: provider.enabled,
      ...(provider.custom ? { custom: provider.custom } : {}),
    })),
    selected: selection,
    noticeSeen: notice,
  };
}

function commitRuntime(next: Map<string, RuntimeProvider>): void {
  runtime.clear();
  for (const [id, provider] of next) runtime.set(id, provider);
}

function persistStore(): Promise<void> {
  return saveAiStore(storeDeps(), storeSnapshot());
}

function persistCache(next: AiCatalogCache): Promise<void> {
  return saveAiCache(cacheDeps(), next);
}

function result(
  ok: boolean,
  partial: {
    code?: AiErrorCode | null;
    status?: number | null;
    detail?: string | null;
    modelCount?: number | null;
    providerId?: string | null;
  } = {},
): AiActionResult {
  return {
    ok,
    code: partial.code ?? null,
    status: partial.status ?? null,
    detail: partial.detail ?? null,
    modelCount: partial.modelCount ?? null,
    providerId: partial.providerId ?? null,
    state: buildAiState(),
  };
}

function modelsResult(
  ok: boolean,
  partial: { code?: AiErrorCode | null; status?: number | null; detail?: string | null; models?: ApiModelSummary[] } = {},
): AiModelsResult {
  return {
    ok,
    code: partial.code ?? null,
    status: partial.status ?? null,
    detail: partial.detail ?? null,
    models: partial.models ?? [],
  };
}

function officialEndpoint(providerId: string, apiKey: string): AiEndpoint | null {
  const def = officialProviderDef(providerId);
  if (!def) return null;
  return {
    providerId: def.id,
    protocol: def.protocol,
    baseUrl: def.baseUrl,
    apiKey,
    policy: officialProviderPolicy(def.baseUrl),
  };
}

function customEndpoint(providerId: string, baseUrl: string, apiKey: string): AiEndpoint {
  return {
    providerId,
    protocol: "openai",
    baseUrl,
    apiKey,
    policy: customProviderPolicy(),
  };
}

function abortProviderChats(providerId: string): void {
  for (const [id, chat] of activeChats) {
    if (chat.providerId !== providerId) continue;
    chat.controller.abort();
    activeChats.delete(id);
  }
}

function catalogForProvider(providerId: string, fetched: Record<string, ProviderCatalog> | null): ProviderCatalog {
  const def = officialProviderDef(providerId);
  const candidate = def && fetched ? fetched[providerId] : undefined;
  if (candidate && Object.keys(candidate).length > 0) return candidate;
  return cache.providers[providerId]?.catalog ?? {};
}

async function refreshOfficialProviders(providerIds: string[]): Promise<void> {
  const started = Date.now();
  const startGeneration = generation;
  const targets: Array<{ id: string; key: string }> = [];
  for (const id of providerIds) {
    const def = officialProviderDef(id);
    const rp = runtime.get(id);
    const key = rp?.key;
    if (def && key && rp?.enabled === true) targets.push({ id, key });
  }
  if (targets.length === 0) return;
  let fetchedCatalogs: Record<string, ProviderCatalog> | null = null;
  try {
    const keys: Record<string, string> = {};
    for (const target of targets) {
      const def = officialProviderDef(target.id);
      if (def) keys[target.id] = def.catalogKey;
    }
    fetchedCatalogs = await fetchModelsDevCatalogs(keys, { userAgent: agentUserAgent() });
  } catch (error) {
    logApp("warn", "ai/catalog refresh failed", { ...errorCodeOf(error), cached: true, ms: Date.now() - started });
  }
  if (startGeneration !== generation) return;

  const nextProviders: Record<string, ProviderCache> = { ...cache.providers };
  const updated: string[] = [];
  for (const target of targets) {
    if (startGeneration !== generation) return;
    if (runtime.get(target.id)?.key !== target.key) continue;
    const endpoint = officialEndpoint(target.id, target.key);
    const def = officialProviderDef(target.id);
    if (!endpoint || !def) continue;
    try {
      const models = await listModels(endpoint, { userAgent: agentUserAgent() });
      const catalog = catalogForProvider(target.id, fetchedCatalogs) ?? cache.providers[target.id]?.catalog ?? {};
      nextProviders[target.id] = { fetchedAt: Date.now(), models, catalog };
      updated.push(target.id);
    } catch (error) {
      logApp("warn", "ai/provider refresh failed", {
        providerId: target.id,
        ...errorCodeOf(error),
        cached: Boolean(cache.providers[target.id]),
      });
    }
  }
  if (startGeneration !== generation) return;
  if (updated.length > 0) {
    cache = { providers: nextProviders };
    try {
      await persistCache(cache);
    } catch (error) {
      logApp("warn", "ai/cache write failed", { error: messageOf(error) });
    }
    let storeChanged = false;
    for (const id of updated) {
      const rp = runtime.get(id);
      if (!rp) continue;
      const models = modelsForProvider(id);
      if (rp.lastModel && !models.some((model) => model.id === rp.lastModel && model.toolCall !== false)) {
        rp.lastModel = null;
        storeChanged = true;
      }
      if (
        selected?.providerId === id &&
        !models.some((model) => model.id === selected!.modelId && model.toolCall !== false)
      ) {
        selected = null;
        storeChanged = true;
      }
    }
    if (storeChanged) {
      try {
        await persistStore();
      } catch (error) {
        logApp("warn", "ai/store write failed", { error: messageOf(error) });
      }
    }
    broadcastState();
    logApp("info", "ai/catalog refreshed", {
      providers: updated,
      models: updated.reduce((sum, id) => sum + (cache.providers[id]?.models.length ?? 0), 0),
      catalog: fetchedCatalogs ? Object.keys(fetchedCatalogs).length : 0,
      ms: Date.now() - started,
    });
  }
}

function triggerBackgroundRefresh(): void {
  if (refreshing) return;
  const stale: string[] = [];
  for (const def of OFFICIAL_PROVIDERS) {
    const rp = runtime.get(def.id);
    if (!rp?.key || rp.enabled !== true) continue;
    const providerCache = cache.providers[def.id];
    if (!providerCache || Date.now() - providerCache.fetchedAt > CATALOG_TTL_MS) stale.push(def.id);
  }
  if (stale.length === 0) return;
  refreshing = refreshOfficialProviders(stale)
    .catch((error) => {
      logApp("warn", "ai/catalog background failed", { ...errorCodeOf(error), ms: 0 });
    })
    .finally(() => {
      refreshing = null;
    });
}

export async function initAi(): Promise<void> {
  const deps = storeDeps();
  runtime.clear();
  selected = null;
  noticeSeen = false;
  let migrated = false;
  let unreadable = false;
  try {
    const loaded = await loadAiStore(deps);
    noticeSeen = loaded.noticeSeen;
    selected = loaded.selected;
    migrated = loaded.migrated;
    for (const provider of loaded.providers) {
      if (!officialProviderDef(provider.id) && !provider.custom) continue;
      const key = decryptKey(deps, provider.keyCipher);
      if (provider.keyCipher && !key) {
        unreadable = true;
        logApp("warn", "ai/key unreadable", {
          providerId: provider.id,
          crypto: deps.crypto.isEncryptionAvailable(),
        });
      }
      runtime.set(provider.id, {
        id: provider.id,
        key,
        lastModel: provider.lastModel,
        enabled: provider.enabled !== false,
        ...(provider.custom ? { custom: provider.custom } : {}),
      });
    }
    if (loaded.problem !== "none" && loaded.problem !== "missing") {
      logApp("warn", "ai/store corrupt", { problem: loaded.problem });
    }
  } catch (error) {
    logApp("warn", "ai/store load failed", { error: messageOf(error) });
  }
  try {
    cache = (await loadAiCache(cacheDeps())) ?? { providers: {} };
  } catch (error) {
    cache = { providers: {} };
    logApp("warn", "ai/cache load failed", { error: messageOf(error) });
  }
  if (selected) {
    const models = modelsForProvider(selected.providerId);
    if (!models.some((model) => model.id === selected!.modelId && model.toolCall !== false)) {
      selected = null;
    }
  }
  // 把 v1 迁移结果写成 v2；解密失败时绝不落盘，避免抹掉原密文
  if (migrated && !unreadable) {
    try {
      await persistStore();
    } catch {
      /* 盘权限问题时下次保存再写 */
    }
  }
}

export function shutdownAi(): void {
  for (const { controller } of activeChats.values()) controller.abort();
  activeChats.clear();
  shutdownAttachmentWorker();
}

function parseCustomModels(raw: unknown): StoredCustomModel[] | null {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 500) return null;
  const out: StoredCustomModel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    const positive = (value: unknown, fallback: number): number =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(10_000_000, Math.round(value)) : fallback;
    out.push({
      id,
      name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : id,
      vision: record.vision === true,
      toolCall: record.toolCall !== false,
      contextWindow: positive(record.contextWindow, DEFAULT_CONTEXT_WINDOW),
      maxOutput: positive(record.maxOutput, DEFAULT_MAX_OUTPUT),
    });
  }
  return out;
}

function mergeCustomModels(existing: StoredCustomModel[], fetched: ApiModelSummary[]): StoredCustomModel[] {
  const out = existing.map((model) => ({ ...model }));
  const byId = new Map(out.map((model) => [model.id, model]));
  for (const model of fetched) {
    if (byId.has(model.id)) {
      const current = byId.get(model.id)!;
      if ((!current.name || current.name === current.id) && model.name && model.name !== model.id) {
        current.name = model.name;
      }
      continue;
    }
    const added: StoredCustomModel = {
      id: model.id,
      name: model.name || model.id,
      vision: false,
      toolCall: true,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxOutput: DEFAULT_MAX_OUTPUT,
    };
    out.push(added);
    byId.set(added.id, added);
  }
  return out;
}

async function handleTestProvider(rawProviderId: unknown, rawKey: unknown): Promise<AiActionResult> {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const explicit = typeof rawKey === "string" ? rawKey.trim() : "";
  const def = officialProviderDef(providerId);
  const custom = runtime.get(providerId)?.custom;
  if (!def && !custom) return result(false, { code: "badRequest", detail: "unknown provider" });
  const key = explicit || runtime.get(providerId)?.key || "";
  if (def && !key) return result(false, { code: "notConfigured" });
  if (key.length > 512) return result(false, { code: "badRequest", detail: "key too long" });
  const endpoint = def
    ? officialEndpoint(providerId, key)
    : customEndpoint(providerId, custom!.baseUrl, key);
  if (!endpoint) return result(false, { code: "badRequest" });
  const started = Date.now();
  try {
    const models = await listModels(endpoint, { userAgent: agentUserAgent() });
    logApp("info", "ai/test ok", { providerId, models: models.length, ms: Date.now() - started });
    return result(true, { modelCount: models.length, providerId });
  } catch (error) {
    const info = errorCodeOf(error);
    logApp("warn", "ai/test failed", { providerId, ...info, ms: Date.now() - started });
    return result(false, info);
  }
}

async function handleFetchModels(raw: unknown): Promise<AiModelsResult> {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<AiDiscoverModelsInput>;
  const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
  const explicit = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const def = officialProviderDef(providerId);
  let endpoint: AiEndpoint | null = null;
  if (def) {
    const key = explicit || runtime.get(providerId)?.key || "";
    if (!key) return modelsResult(false, { code: "notConfigured" });
    if (key.length > 512) return modelsResult(false, { code: "badRequest", detail: "key too long" });
    endpoint = officialEndpoint(providerId, key);
  } else {
    const existing = runtime.get(providerId)?.custom;
    const baseUrl = normalizeBaseUrl(input.baseUrl ?? existing?.baseUrl);
    if (!baseUrl) return modelsResult(false, { code: "badRequest", detail: "invalid base URL" });
    const key = explicit || runtime.get(providerId)?.key || "";
    if (key.length > 512) return modelsResult(false, { code: "badRequest", detail: "key too long" });
    endpoint = customEndpoint(providerId || "custom_draft", baseUrl, key);
  }
  if (!endpoint) return modelsResult(false, { code: "badRequest" });
  try {
    const models = await listModels(endpoint, { userAgent: agentUserAgent() });
    logApp("info", "ai/models ok", { providerId: providerId || "custom", models: models.length });
    return modelsResult(true, { models });
  } catch (error) {
    const info = errorCodeOf(error);
    logApp("warn", "ai/models failed", { providerId: providerId || "custom", ...info });
    return modelsResult(false, info);
  }
}

async function handleSaveKey(rawProviderId: unknown, rawKey: unknown): Promise<AiActionResult> {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const def = officialProviderDef(providerId);
  if (!def) return result(false, { code: "badRequest", detail: "unknown provider" });
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!key) return result(false, { code: "emptyKey" });
  if (key.length > 512) return result(false, { code: "badRequest", detail: "key too long" });
  if (!safeStorage.isEncryptionAvailable()) return result(false, { code: "safeStorageUnavailable" });
  const started = Date.now();
  const myGeneration = ++generation;
  const endpoint = officialEndpoint(providerId, key);
  if (!endpoint) return result(false, { code: "badRequest" });
  try {
    const models = await listModels(endpoint, { userAgent: agentUserAgent() });
    if (myGeneration !== generation) return result(false, { code: "cancelled" });
    let catalog = cache.providers[providerId]?.catalog ?? {};
    try {
      const fetched = await fetchModelsDevCatalogs(
        { [providerId]: def.catalogKey },
        { userAgent: agentUserAgent() },
      );
      catalog = fetched[providerId] ?? catalog;
    } catch (error) {
      logApp("warn", "ai/catalog fetch failed during save", { providerId, ...errorCodeOf(error) });
    }
    if (myGeneration !== generation) return result(false, { code: "cancelled" });
    const merged = mergeModels(models, catalog, { id: def.id, name: def.name });
    const previous = runtime.get(providerId);
    const previousModel = previous?.lastModel ?? null;
    const nextModel =
      previousModel && merged.some((model) => model.id === previousModel && model.toolCall !== false)
        ? previousModel
        : null;
    let nextSelected = selected;
    if (nextSelected?.providerId === providerId) {
      const stillValid = merged.some(
        (model) => model.id === nextSelected!.modelId && model.toolCall !== false,
      );
      if (!stillValid) nextSelected = nextModel ? { providerId, modelId: nextModel } : null;
    }
    const nextRuntime = new Map(runtime);
    nextRuntime.set(providerId, {
      id: providerId,
      key,
      lastModel: nextModel,
      enabled: previous?.enabled ?? false,
    });
    const nextCache: AiCatalogCache = {
      providers: {
        ...cache.providers,
        [providerId]: { fetchedAt: Date.now(), models, catalog },
      },
    };
    // 先落盘成功再切换内存状态：写盘失败不能假装保存成功
    await saveAiStore(storeDeps(), storeSnapshot(nextRuntime, nextSelected, noticeSeen));
    commitRuntime(nextRuntime);
    selected = nextSelected;
    cache = nextCache;
    try {
      await persistCache(nextCache);
    } catch (error) {
      logApp("warn", "ai/cache write failed", { error: messageOf(error) });
    }
    broadcastState();
    logApp("info", "ai/save-key ok", { providerId, models: merged.length, ms: Date.now() - started });
    return result(true, { modelCount: merged.length, providerId });
  } catch (error) {
    const info = errorCodeOf(error);
    logApp("warn", "ai/save-key failed", { providerId, ...info, ms: Date.now() - started });
    return result(false, info);
  }
}

async function handleSaveCustom(raw: unknown): Promise<AiActionResult> {
  if (!raw || typeof raw !== "object") return result(false, { code: "badRequest" });
  const input = raw as Partial<AiCustomProviderInput>;
  const rawId = typeof input.id === "string" ? input.id.trim() : "";
  const existing = rawId ? runtime.get(rawId) : undefined;
  if (rawId && (!existing || !existing.custom)) {
    return result(false, { code: "badRequest", detail: "unknown provider" });
  }
  const id = existing ? rawId : `custom_${randomUUID().slice(0, 8)}`;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) return result(false, { code: "badRequest", detail: "invalid name" });
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (!baseUrl) return result(false, { code: "badRequest", detail: "invalid base URL" });
  const parsedModels = parseCustomModels(input.models);
  if (!parsedModels) return result(false, { code: "badRequest", detail: "too many models" });
  const explicitKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (explicitKey.length > 512) return result(false, { code: "badRequest", detail: "key too long" });
  if (explicitKey && !safeStorage.isEncryptionAvailable()) {
    return result(false, { code: "safeStorageUnavailable" });
  }
  const nextKey = explicitKey || existing?.key || null;
  const started = Date.now();
  const myGeneration = ++generation;
  let models = parsedModels;
  if (input.autoFetch !== false) {
    try {
      const fetched = await listModels(customEndpoint(id, baseUrl, nextKey ?? ""), {
        userAgent: agentUserAgent(),
      });
      if (myGeneration !== generation) return result(false, { code: "cancelled" });
      models = mergeCustomModels(models, fetched);
    } catch (error) {
      logApp("warn", "ai/custom auto-fetch failed", { providerId: id, ...errorCodeOf(error) });
    }
  }
  if (myGeneration !== generation) return result(false, { code: "cancelled" });
  const previousLast = existing?.lastModel ?? null;
  const nextLast =
    previousLast && models.some((model) => model.id === previousLast && model.toolCall !== false)
      ? previousLast
      : null;
  const custom: StoredCustomProvider = { name, baseUrl, models };
  const nextRuntime = new Map(runtime);
  let nextSelected = selected;
  if (nextSelected?.providerId === id) {
    const stillValid = models.some(
      (model) => model.id === nextSelected!.modelId && model.toolCall !== false,
    );
    if (!stillValid) nextSelected = nextLast ? { providerId: id, modelId: nextLast } : null;
  }
  nextRuntime.set(id, {
    id,
    key: nextKey,
    lastModel: nextLast,
    enabled: existing?.enabled ?? false,
    custom,
  });
  try {
    await saveAiStore(storeDeps(), storeSnapshot(nextRuntime, nextSelected, noticeSeen));
  } catch (error) {
    logApp("warn", "ai/save-custom persist failed", { providerId: id, error: messageOf(error) });
    return result(false, { code: "unknown", detail: null });
  }
  commitRuntime(nextRuntime);
  selected = nextSelected;
  broadcastState();
  logApp("info", "ai/save-custom ok", {
    providerId: id,
    models: models.length,
    keyed: Boolean(nextKey),
    ms: Date.now() - started,
  });
  return result(true, { modelCount: models.length, providerId: id });
}

async function handleDeleteProvider(rawProviderId: unknown): Promise<AiActionResult> {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const existing = runtime.get(providerId);
  if (!providerId || !existing?.custom || officialProviderDef(providerId)) {
    return result(false, { code: "badRequest", detail: "unknown provider" });
  }
  abortProviderChats(providerId);
  const nextRuntime = new Map(runtime);
  nextRuntime.delete(providerId);
  const nextSelected = selected?.providerId === providerId ? null : selected;
  const nextProviders = { ...cache.providers };
  delete nextProviders[providerId];
  try {
    await saveAiStore(storeDeps(), storeSnapshot(nextRuntime, nextSelected, noticeSeen));
  } catch (error) {
    logApp("warn", "ai/delete-provider persist failed", { providerId, error: messageOf(error) });
    return result(false, { code: "unknown" });
  }
  commitRuntime(nextRuntime);
  selected = nextSelected;
  cache = { providers: nextProviders };
  try {
    await persistCache(cache);
  } catch (error) {
    logApp("warn", "ai/cache write failed", { error: messageOf(error) });
  }
  broadcastState();
  logApp("info", "ai/delete-provider ok", { providerId });
  return result(true, { providerId });
}

function handleCopyKey(rawProviderId: unknown): AiActionResult {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const existing = runtime.get(providerId);
  const def = officialProviderDef(providerId);
  if (!providerId || (!existing && !def)) return result(false, { code: "badRequest", detail: "unknown provider" });
  if (!existing?.key) return result(false, { code: "notConfigured", providerId });
  // 明文只在主进程里进剪贴板，不返回渲染层；日志只记供应商 id
  clipboard.writeText(existing.key);
  logApp("info", "ai/copy-key ok", { providerId });
  return result(true, { providerId });
}

async function handleClearKey(rawProviderId: unknown): Promise<AiActionResult> {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const existing = runtime.get(providerId);
  if (!providerId || !existing) return result(false, { code: "badRequest", detail: "unknown provider" });
  generation += 1;
  abortProviderChats(providerId);
  if (existing.custom) {
    existing.key = null;
  } else {
    existing.key = null;
    existing.lastModel = null;
    if (selected?.providerId === providerId) selected = null;
    const nextProviders = { ...cache.providers };
    delete nextProviders[providerId];
    cache = { providers: nextProviders };
    try {
      await persistCache(cache);
    } catch (error) {
      logApp("warn", "ai/cache write failed", { error: messageOf(error) });
    }
  }
  try {
    await persistStore();
  } catch (error) {
    logApp("warn", "ai/clear-key persist failed", { error: messageOf(error) });
  }
  broadcastState();
  logApp("info", "ai/clear-key ok", { providerId });
  return result(true, { providerId });
}

async function handleSetProviderEnabled(
  rawProviderId: unknown,
  rawEnabled: unknown,
): Promise<AiActionResult> {
  const providerId = typeof rawProviderId === "string" ? rawProviderId.trim() : "";
  const enabled = rawEnabled === true;
  const def = officialProviderDef(providerId);
  const existing = runtime.get(providerId);
  if (!providerId || typeof rawEnabled !== "boolean" || (!def && !existing?.custom)) {
    return result(false, { code: "badRequest", detail: "unknown provider" });
  }
  if (enabled) {
    if (existing?.enabled === true) return result(true, { providerId });
    const nextRuntime = new Map(runtime);
    const nextProvider: RuntimeProvider = existing
      ? { ...existing, enabled: true }
      : { id: providerId, key: null, lastModel: null, enabled: true };
    nextRuntime.set(providerId, nextProvider);
    try {
      await saveAiStore(storeDeps(), storeSnapshot(nextRuntime, selected, noticeSeen));
    } catch (error) {
      logApp("warn", "ai/enable-provider persist failed", { providerId, error: messageOf(error) });
      return result(false, { code: "unknown" });
    }
    commitRuntime(nextRuntime);
    broadcastState();
    triggerBackgroundRefresh();
    logApp("info", "ai/provider enabled", { providerId });
    return result(true, { providerId });
  }
  abortProviderChats(providerId);
  const nextRuntime = new Map(runtime);
  const nextProvider: RuntimeProvider = existing
    ? { ...existing, enabled: false }
    : { id: providerId, key: null, lastModel: null, enabled: false };
  nextRuntime.set(providerId, nextProvider);
  const nextSelected = selected?.providerId === providerId ? null : selected;
  try {
    await saveAiStore(storeDeps(), storeSnapshot(nextRuntime, nextSelected, noticeSeen));
  } catch (error) {
    logApp("warn", "ai/disable-provider persist failed", { providerId, error: messageOf(error) });
    return result(false, { code: "unknown" });
  }
  commitRuntime(nextRuntime);
  selected = nextSelected;
  broadcastState();
  logApp("info", "ai/provider disabled", { providerId });
  return result(true, { providerId });
}

async function handleSetModel(rawModel: unknown): Promise<AiState> {
  const modelKey = typeof rawModel === "string" ? rawModel.trim() : "";
  if (!modelKey) return buildAiState();
  const current = buildAiState();
  const model = current.models.find((item) => item.key === modelKey && item.toolCall !== false);
  if (!model) return current;
  selected = { providerId: model.providerId, modelId: model.id };
  const rp = runtime.get(model.providerId);
  if (rp) rp.lastModel = model.id;
  try {
    await persistStore();
  } catch (error) {
    logApp("warn", "ai/set-model persist failed", { error: messageOf(error) });
  }
  broadcastState();
  return buildAiState();
}

async function handleDismissNotice(): Promise<AiState> {
  noticeSeen = true;
  try {
    await persistStore();
  } catch (error) {
    logApp("warn", "ai/dismiss-notice persist failed", { error: messageOf(error) });
  }
  broadcastState();
  return buildAiState();
}

function validChatRequest(request: Partial<AiChatRequest> | null): request is Partial<AiChatRequest> & {
  id: string;
  sessionId: string;
  providerId: string;
  model: string;
  messages: AiChatRequest["messages"];
  tools: AiChatRequest["tools"];
} {
  return Boolean(
    request &&
      typeof request === "object" &&
      typeof request.id === "string" &&
      request.id &&
      request.id.length <= 160 &&
      typeof request.sessionId === "string" &&
      SESSION_ID_RE.test(request.sessionId) &&
      typeof request.providerId === "string" &&
      request.providerId.trim() &&
      request.providerId.length <= 120 &&
      typeof request.model === "string" &&
      request.model.trim() &&
      Array.isArray(request.messages) &&
      Array.isArray(request.tools),
  );
}

async function handleChat(
  event: Electron.IpcMainInvokeEvent,
  raw: unknown,
): Promise<AiChatResult> {
  const request = raw as Partial<AiChatRequest> | null;
  if (!validChatRequest(request)) {
    return { ok: false, code: "badRequest", status: null, detail: "invalid request" };
  }
  const id = request.id;
  if (activeChats.has(id)) return { ok: false, code: "badRequest", status: null, detail: "duplicate request id" };
  const providerId = request.providerId.trim();
  const def = officialProviderDef(providerId);
  const rp = runtime.get(providerId);
  if (def) {
    if (!rp?.key) return { ok: false, code: "notConfigured", status: null, detail: null };
    if (rp.enabled === false) return { ok: false, code: "disabled", status: null, detail: null };
  } else if (!rp?.custom) {
    return { ok: false, code: "notConfigured", status: null, detail: null };
  } else if (rp.enabled === false) {
    return { ok: false, code: "disabled", status: null, detail: null };
  }
  const models = modelsForProvider(providerId);
  const modelInfo = models.find((model) => model.id === request.model.trim());
  if (!modelInfo || modelInfo.toolCall === false) {
    return { ok: false, code: "invalidModel", status: null, detail: null };
  }
  const protocol: AiProviderProtocol = def?.protocol ?? "openai";
  const baseUrl = def?.baseUrl ?? rp.custom!.baseUrl;
  const policy = def ? officialProviderPolicy(def.baseUrl) : customProviderPolicy();
  const controller = new AbortController();
  activeChats.set(id, { controller, sender: event.sender, providerId });
  const started = Date.now();
  try {
    const message = await streamChat({
      apiKey: rp.key ?? "",
      model: modelInfo.id,
      providerId,
      protocol,
      baseUrl,
      policy,
      maxOutput: modelInfo.maxOutput,
      sessionId: request.sessionId,
      userAgent: agentUserAgent(),
      messages: request.messages,
      tools: request.tools,
      signal: controller.signal,
      onDelta: (delta) => {
        if (event.sender.isDestroyed()) return;
        event.sender.send(CHANNELS.aiStream, { id, kind: delta.kind, delta: delta.text });
      },
    });
    logApp("info", "ai/chat ok", {
      providerId,
      model: modelInfo.id,
      ms: Date.now() - started,
      toolCalls: message.toolCalls.length,
      promptTokens: message.usage?.promptTokens ?? undefined,
      completionTokens: message.usage?.completionTokens ?? undefined,
      finish: message.finishReason ?? undefined,
    });
    return { ok: true, message };
  } catch (error) {
    const info = errorCodeOf(error);
    logApp(info.code === "cancelled" ? "info" : "warn", "ai/chat failed", {
      providerId,
      model: modelInfo.id,
      ...info,
      ms: Date.now() - started,
    });
    return { ok: false, ...info };
  } finally {
    activeChats.delete(id);
  }
}

export function registerAiChannels(): void {
  registerAiFileChannels();
  ipcMain.handle(CHANNELS.aiState, (): AiState => {
    triggerBackgroundRefresh();
    return buildAiState();
  });
  ipcMain.handle(CHANNELS.aiTest, (_event, providerId: unknown, apiKey: unknown) =>
    handleTestProvider(providerId, apiKey),
  );
  ipcMain.handle(CHANNELS.aiFetchModels, (_event, input: unknown) => handleFetchModels(input));
  ipcMain.handle(CHANNELS.aiSaveKey, (_event, providerId: unknown, apiKey: unknown) =>
    handleSaveKey(providerId, apiKey),
  );
  ipcMain.handle(CHANNELS.aiSaveCustom, (_event, input: unknown) => handleSaveCustom(input));
  ipcMain.handle(CHANNELS.aiDeleteProvider, (_event, providerId: unknown) =>
    handleDeleteProvider(providerId),
  );
  ipcMain.handle(CHANNELS.aiClearKey, (_event, providerId: unknown) => handleClearKey(providerId));
  ipcMain.handle(CHANNELS.aiCopyKey, (_event, providerId: unknown) => handleCopyKey(providerId));
  ipcMain.handle(CHANNELS.aiSetProviderEnabled, (_event, providerId: unknown, enabled: unknown) =>
    handleSetProviderEnabled(providerId, enabled),
  );
  ipcMain.handle(CHANNELS.aiSetModel, (_event, model: unknown) => handleSetModel(model));
  ipcMain.handle(CHANNELS.aiDismissNotice, () => handleDismissNotice());
  ipcMain.on(CHANNELS.aiAbort, (_event, id: unknown) => {
    if (typeof id !== "string") return;
    activeChats.get(id)?.controller.abort();
  });
  ipcMain.handle(CHANNELS.aiChat, (event, raw: unknown) => handleChat(event, raw));
}
