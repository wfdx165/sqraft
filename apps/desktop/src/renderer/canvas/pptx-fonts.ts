/**
 * PPT 可编辑导出（R21）：字体嵌入解析（渲染层）。
 *
 * 候选来自规划器（plan.fonts.toEmbed），来源优先级：文档内嵌字体 → Geist →
 * 系统字体。字节型输入（文档字体 / Geist）在渲染层准备，系统字体交给主进程按族名
 * 解析；所有转换（TTF / OTF / WOFF / WOFF2 / 字体集 face → EOT）统一经白名单 IPC
 * `font:to-eot` 由主进程的 `fonteditor-core` 完成，避免把 WASM 塞进渲染层 CSP。
 */
import type { DocState } from "@sqraft/core";
import geistItalicDataUrl from "../assets/fonts/geist-variable-italic.ttf?base64";
import geistNormalDataUrl from "../assets/fonts/geist-variable-normal.ttf?base64";
import type { FontToEotInput, FontToEotRequest, FontToEotResult } from "../../shared/ipc";
import { allFonts } from "../fonts";
import { logWarn } from "../log";
import type { PptxEditablePlan, PptxFontCandidate } from "./pptx-editable-plan";
import type { PptxEditableFontResolution } from "./pptx-editable-flow";
import type { PptxEmbeddedFontPart } from "./pptx-native-xml";

export interface FontEmbeddingDeps {
  toEot(request: FontToEotRequest): Promise<FontToEotResult>;
  loadGeist(italic: boolean): Promise<Uint8Array | null>;
}

type Slot = "regular" | "bold" | "italic" | "boldItalic";

const SLOT_ORDER: Slot[] = ["regular", "bold", "italic", "boldItalic"];

function slotOf(weight: number, italic: boolean): Slot {
  const bold = weight >= 600;
  if (bold) return italic ? "boldItalic" : "bold";
  return italic ? "italic" : "regular";
}

function decodeDataUrl(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const body = dataUrl.slice(comma + 1);
  try {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

async function defaultLoadGeist(italic: boolean): Promise<Uint8Array | null> {
  return decodeDataUrl(italic ? geistItalicDataUrl : geistNormalDataUrl);
}

/** 供测试 / 诊断直接读取内联的 Geist 字体内嵌字节。 */
export async function loadGeistFontBytes(italic: boolean): Promise<Uint8Array | null> {
  return defaultLoadGeist(italic);
}

function defaultDeps(): FontEmbeddingDeps {
  return {
    toEot: (request) => window.sqraft.font.toEot(request),
    loadGeist: defaultLoadGeist,
  };
}

export interface FontSlotRequest {
  family: string;
  slot: Slot;
  weight: number;
  italic: boolean;
  source: PptxFontCandidate["source"];
}

export function buildFontRequests(plan: PptxEditablePlan): FontSlotRequest[] {
  return requestsOf(plan.fonts.toEmbed);
}

function requestsOf(candidates: readonly PptxFontCandidate[]): FontSlotRequest[] {
  const out: FontSlotRequest[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const slot = slotOf(candidate.weight, candidate.italic);
    const key = `${candidate.family.toLowerCase()}|${slot}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const slotWeight = slot === "bold" || slot === "boldItalic" ? 700 : 400;
    out.push({
      family: candidate.family,
      slot,
      weight: slotWeight,
      italic: slot === "italic" || slot === "boldItalic",
      source: candidate.source,
    });
  }
  return out;
}

function closestDocFont(doc: DocState, request: FontSlotRequest): { bytes: Uint8Array } | null {
  const family = request.family.trim().toLowerCase();
  const matches = allFonts().filter((record) => record.family.trim().toLowerCase() === family);
  if (matches.length === 0) return null;
  const wantItalic = request.italic;
  const scored = matches
    .map((record) => {
      let score = 0;
      if ((record.style === "italic") === wantItalic) score += 100;
      score -= Math.abs(record.weight - request.weight) / 20;
      return { record, score };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0]?.record;
  if (!best || !best.bytes || best.bytes.length === 0) return null;
  return { bytes: best.bytes };
}

const GEIST_EMBED_VERSION = "geist-ttf-variable-v1";
const MAX_PREPARED_CACHE = 4;
const preparedFontsCache = new Map<string, Promise<PptxEditableFontResolution>>();

/** 预检与导出共享的缓存键：候选槽位 + 文档字体指纹 + 内联 Geist 版本。 */
export function fontPreparationKey(doc: DocState, plan: PptxEditablePlan): string {
  const requests = requestsOf(plan.fonts.toEmbed)
    .map((request) => `${request.family.toLowerCase()}|${request.slot}|${request.weight}|${request.italic ? 1 : 0}|${request.source}`)
    .join(";");
  const docFonts = (doc.fonts ?? [])
    .map((font) => `${font.assetId}|${font.family.toLowerCase()}|${font.weight}|${font.style}`)
    .join(";");
  return `${requests}||${docFonts}||${GEIST_EMBED_VERSION}`;
}

/** 仅测试用：清掉字体准备缓存。 */
export function clearPreparedFontsCacheForTests(): void {
  preparedFontsCache.clear();
}

/**
 * 预检与导出共用的字体准备：解析候选字体 → 经主进程转换 → 返回同一份结果与 Promise。
 * 同一缓存键重复调用不会重复转换；失败结果同样缓存，保证预检与导出口径一致。
 */
export function prepareEmbeddedFonts(
  doc: DocState,
  plan: PptxEditablePlan,
  deps: FontEmbeddingDeps = defaultDeps(),
): Promise<PptxEditableFontResolution> {
  const candidates = plan.fonts.toEmbed;
  if (candidates.length === 0) {
    return Promise.resolve({ fonts: [], failedFamilies: [], embeddedFamilies: [], embeddedBytes: 0 });
  }
  const key = fontPreparationKey(doc, plan);
  const cached = preparedFontsCache.get(key);
  if (cached) return cached;
  const promise = resolveEmbeddedFonts(doc, plan, deps).catch((error: unknown) => {
    logWarn("export/pptx font prepare failed", { count: candidates.length, error: String(error) });
    return {
      fonts: [],
      failedFamilies: [...new Set(candidates.map((font) => font.family))],
      embeddedFamilies: [],
      embeddedBytes: 0,
    };
  });
  preparedFontsCache.set(key, promise);
  if (preparedFontsCache.size > MAX_PREPARED_CACHE) {
    const oldest = preparedFontsCache.keys().next().value;
    if (oldest !== undefined) preparedFontsCache.delete(oldest);
  }
  return promise;
}

/** 解析嵌入字体：返回可写进 PPTX 的字体部件、失败族与成功族。 */
export async function resolveEmbeddedFonts(
  doc: DocState,
  plan: PptxEditablePlan,
  deps: FontEmbeddingDeps = defaultDeps(),
): Promise<PptxEditableFontResolution> {
  const requests = requestsOf(plan.fonts.toEmbed);
  const failedFamilies: string[] = [];
  if (requests.length === 0) return { fonts: [], failedFamilies, embeddedFamilies: [], embeddedBytes: 0 };

  const geistCache = new Map<boolean, Uint8Array | null>();
  const inputs: FontToEotInput[] = [];
  const pending: { request: FontSlotRequest; inputIndex: number }[] = [];

  for (const request of requests) {
    if (request.source === "doc") {
      const found = closestDocFont(doc, request);
      if (!found) {
        failedFamilies.push(request.family);
        continue;
      }
      const index = inputs.length;
      inputs.push({
        family: request.family,
        weight: request.weight,
        italic: request.italic,
        bytes: found.bytes,
      });
      pending.push({ request, inputIndex: index });
      continue;
    }
    if (request.source === "geist") {
      if (!geistCache.has(request.italic)) {
        geistCache.set(request.italic, await Promise.resolve(deps.loadGeist(request.italic)).catch(() => null));
      }
      const bytes = geistCache.get(request.italic);
      if (!bytes || bytes.length === 0) {
        failedFamilies.push(request.family);
        continue;
      }
      const index = inputs.length;
      inputs.push({
        family: request.family,
        weight: request.weight,
        italic: request.italic,
        bytes,
      });
      pending.push({ request, inputIndex: index });
      continue;
    }
    // system：主进程按族名 / 字重 / 样式解析
    const index = inputs.length;
    inputs.push({
      family: request.family,
      weight: request.weight,
      italic: request.italic,
    });
    pending.push({ request, inputIndex: index });
  }

  if (inputs.length === 0) return { fonts: [], failedFamilies, embeddedFamilies: [], embeddedBytes: 0 };

  let response: FontToEotResult;
  try {
    response = await deps.toEot({ items: inputs });
  } catch (error) {
    logWarn("export/pptx font convert failed", { count: inputs.length, error: String(error) });
    return {
      fonts: [],
      failedFamilies: [...new Set(requests.map((request) => request.family))],
      embeddedFamilies: [],
      embeddedBytes: 0,
    };
  }

  const partsByFamily = new Map<string, PptxEmbeddedFontPart>();

  for (const { request, inputIndex } of pending) {
    const result = response.results[inputIndex];
    if (!result || !result.ok || !result.fntdata || result.fntdata.length === 0) {
      if (!failedFamilies.includes(request.family)) failedFamilies.push(request.family);
      continue;
    }
    const key = request.family.toLowerCase();
    let part = partsByFamily.get(key);
    if (!part) {
      part = { family: request.family };
      partsByFamily.set(key, part);
    }
    part[request.slot] = result.fntdata;
  }

  const fonts = [...partsByFamily.values()].filter((part) => SLOT_ORDER.some((slot) => Boolean(part[slot])));
  const embeddedBytes = fonts.reduce(
    (total, part) => total + SLOT_ORDER.reduce((sum, slot) => sum + (part[slot]?.length ?? 0), 0),
    0,
  );
  return {
    fonts,
    failedFamilies: [...new Set(failedFamilies)],
    embeddedFamilies: [...new Set(fonts.map((part) => part.family))],
    embeddedBytes,
  };
}
