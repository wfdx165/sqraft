/** 官方供应商定义与网络放行策略（自定义供应商不限制主机，官方固定域名）。 */
import type { AiProviderProtocol } from "../../shared/ipc";
import type { HopPolicy } from "../net/client";

export interface OfficialProviderDef {
  id: string;
  name: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  catalogKey: string;
}

export const OFFICIAL_PROVIDERS: OfficialProviderDef[] = [
  {
    id: "opencode-go",
    name: "OpenCode Go",
    protocol: "openai",
    baseUrl: "https://opencode.ai/zen/go/v1",
    catalogKey: "opencode-go",
  },
  {
    id: "openai",
    name: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    catalogKey: "openai",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    catalogKey: "anthropic",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    catalogKey: "google",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    catalogKey: "deepseek",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    catalogKey: "openrouter",
  },
];

const OFFICIAL_MAP = new Map(OFFICIAL_PROVIDERS.map((provider) => [provider.id, provider]));

export function officialProviderDef(id: string): OfficialProviderDef | undefined {
  return OFFICIAL_MAP.get(id);
}

export function officialCatalogKeys(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const provider of OFFICIAL_PROVIDERS) out[provider.id] = provider.catalogKey;
  return out;
}

export function customProviderPolicy(): HopPolicy {
  return (url) => url.protocol === "http:" || url.protocol === "https:";
}

export function officialProviderPolicy(baseUrl: string): HopPolicy {
  let target: URL;
  try {
    target = new URL(baseUrl);
  } catch {
    return () => false;
  }
  const prefix = target.pathname.endsWith("/") ? target.pathname : `${target.pathname}/`;
  return (url) => url.protocol === "https:" && url.origin === target.origin && url.pathname.startsWith(prefix);
}
