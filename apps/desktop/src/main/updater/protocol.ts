/**
 * 更新协议（纯函数，不碰 Electron / 文件系统，可在 Node 下直接测试）：
 * 清单形状校验、版本比较、下载地址校验。
 *
 * 信任链是 HTTPS + `sha256` + 替换前的 `codesign` / Team 校验；
 * 不再按域名白名单限制下载地址（只拒绝非 HTTPS 与非本机 HTTP）。
 */
import type { MessageKey, MessageParams } from "../../shared/i18n";

/** 清单校验失败：只携带文案 key 与参数，由调用方按界面语言翻译。 */
export class UpdateManifestError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly params?: MessageParams,
  ) {
    super(key);
    this.name = "UpdateManifestError";
  }
}

/**
 * 可自动安装的资产键：macOS 按架构选（ADR-0046），Windows 目前只有 x64。
 * 清单里另有 `<key>-dmg`（手动安装包），客户端不读它，所以不强制要求。
 */
export const ASSET_KEYS = ["mac-arm64", "mac-x64", "win-x64"] as const;

/** 当前平台与架构对应的资产键；未知返回 null（调用方退化为“只提示”）。 */
export function assetKeyFor(platform: string, arch: string): string | null {
  if (arch !== "arm64" && arch !== "x64") return null;
  if (platform === "win32") return arch === "x64" ? "win-x64" : null;
  return `mac-${arch}`;
}

export interface UpdateAsset {
  url: string;
  size?: number;
  sha256: string;
}

export interface LatestManifest {
  version: string;
  publishedAt: string | null;
  notes: string | null;
  assets: Record<string, UpdateAsset>;
  /**
   * 可选：运行该版本所需的最低 macOS 版本（如 `"12.0"`）。
   * 缺省 = 不限制；客户端必须在清单填值之前就认识它，否则老系统用户会白下载一次。
   */
  minOS: string | null;
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
/** macOS 版本号：允许 `12` / `12.0` / `12.0.1`，不允许预发布串。 */
const MIN_OS_PATTERN = /^\d+(?:\.\d+){0,2}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

/** 拆成三段数字 + 预发布串；非法段按 0 处理，保证比较不抛错。 */
function splitVersion(value: string): { numbers: number[]; pre: string } {
  const clean = value.trim().replace(/^v/i, "");
  const dash = clean.indexOf("-");
  const core = dash === -1 ? clean : clean.slice(0, dash);
  const pre = dash === -1 ? "" : clean.slice(dash + 1);
  const numbers = core.split(".").map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  return { numbers, pre };
}

/** 语义化比较：a 大于 b 返回 1，相等 0，小于 -1。正式版高于同号预发布版。 */
export function compareVersions(a: string, b: string): number {
  const left = splitVersion(a);
  const right = splitVersion(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre > right.pre ? 1 : -1;
}

/** 更新清单的地址：客户端与"测试连接"共用同一处，避免两处拼出不同 URL。 */
export function latestApiUrl(apiOrigin: string): string {
  return `${apiOrigin.replace(/\/+$/, "")}/api/front/meta/latest`;
}

export interface UpdateUrlOptions {
  /** 仅开发 / 测试：放行 http://127.0.0.1 与 http://localhost（打包版必须为 false） */
  allowLocalHttp?: boolean;
}

/**
 * 下载地址校验：HTTPS，或显式开启的开发机本机 HTTP。
 * 不做域名白名单；真正的防线是下载后的 `sha256` 与替换前的签名 / Team 校验。
 */
export function isTrustedUpdateUrl(raw: string | URL, options: UpdateUrlOptions = {}): boolean {
  let url: URL;
  if (raw instanceof URL) {
    url = raw;
  } else {
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
  }
  if (url.protocol === "https:") return true;
  return (
    options.allowLocalHttp === true &&
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost")
  );
}

function asAsset(value: unknown, options: UpdateUrlOptions): UpdateAsset | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const url = typeof record.url === "string" ? record.url.trim() : "";
  const sha256 = typeof record.sha256 === "string" ? record.sha256.trim() : "";
  if (!url || !SHA256_PATTERN.test(sha256)) return null;
  if (!isTrustedUpdateUrl(url, options)) return null;
  const size = typeof record.size === "number" && record.size > 0 ? record.size : undefined;
  return size === undefined ? { url, sha256 } : { url, size, sha256 };
}

/**
 * 校验 `latest.json`。任何一项不合格都直接抛错而不是猜——
 * 更新链路出错的代价比"这次不更新"大得多。
 */
export function parseLatest(raw: unknown, options: UpdateUrlOptions = {}): LatestManifest {
  if (!raw || typeof raw !== "object") throw new UpdateManifestError("update.manifestNotObject");
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === "string" ? record.version.trim() : "";
  if (!VERSION_PATTERN.test(version)) {
    throw new UpdateManifestError("update.manifestVersion", { value: String(record.version) });
  }

  const assetsRecord = record.assets;
  if (!assetsRecord || typeof assetsRecord !== "object") throw new UpdateManifestError("update.manifestAssets");
  const assets: Record<string, UpdateAsset> = {};
  for (const [key, value] of Object.entries(assetsRecord as Record<string, unknown>)) {
    const asset = asAsset(value, options);
    if (asset) assets[key] = asset;
  }
  if (!ASSET_KEYS.some((key) => assets[key])) throw new UpdateManifestError("update.manifestAsset");

  const publishedAt = typeof record.publishedAt === "string" ? record.publishedAt : null;
  const notes = typeof record.notes === "string" && record.notes.trim() ? record.notes : null;

  // minOS 可选：JSON 里省略或写 null 都表示不限制；写了字符串就必须是合法的 macOS 版本号
  let minOS: string | null = null;
  if (record.minOS !== undefined && record.minOS !== null) {
    const value = typeof record.minOS === "string" ? record.minOS.trim() : "";
    if (!value || !MIN_OS_PATTERN.test(value)) {
      throw new UpdateManifestError("update.manifestMinOS", { value: String(record.minOS) });
    }
    minOS = value;
  }

  return { version, publishedAt, notes, assets, minOS };
}

/**
 * 把 `/api/front/meta/latest` 的 `data` 适配成 `LatestManifest`：
 * 时间是 Unix 秒，`notes` / `min_os` 允许 null；`data = null` 表示没有清单。
 */
export function parseApiLatest(data: unknown, options: UpdateUrlOptions = {}): LatestManifest | null {
  if (data === null) return null;
  if (!data || typeof data !== "object") throw new UpdateManifestError("update.manifestNotObject");
  const record = data as Record<string, unknown>;
  let published: string | null = null;
  if (typeof record.published_at === "number" && Number.isFinite(record.published_at)) {
    const date = new Date(record.published_at * 1000);
    if (!Number.isNaN(date.getTime())) published = date.toISOString();
  }
  return parseLatest(
    {
      version: record.version,
      publishedAt: published,
      notes: record.notes,
      minOS: record.min_os,
      assets: record.assets,
    },
    options,
  );
}
