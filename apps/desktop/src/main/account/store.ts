/**
 * `account.json` 的读写。
 *
 * 只在这里碰磁盘与 safeStorage；不 import electron，测试注入假 crypto 与临时目录。
 * 令牌是密文，其余字段（脱敏邮箱、有效期、设备身份）是明文。
 */
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../files";
import type {
  AccountDevice,
  AccountPending,
  AccountSession,
  CryptoPort,
  LoadProblem,
  StoredAccount,
} from "./types";

const VERSION = 1;

export interface AccountFallback {
  device: AccountDevice;
  machineKey: string;
}

export interface LoadResult {
  account: StoredAccount;
  /** 解密后的裸令牌；未登录 / 解密失败时为 null */
  token: string | null;
  /** 只用于日志，不直接展示 */
  problem: LoadProblem;
}

export interface StoreDeps {
  file: string;
  crypto: CryptoPort;
  readFile?: (path: string) => Promise<string>;
  writeFile?: typeof writeFileAtomic;
  platform?: NodeJS.Platform;
}

export function emptyAccount(fallback: AccountFallback): StoredAccount {
  return {
    version: VERSION,
    token: null,
    expiresAt: null,
    account: null,
    session: null,
    seat: null,
    device: { ...fallback.device },
    machineKey: fallback.machineKey,
    pending: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseDevice(value: unknown): AccountDevice | null {
  if (!isRecord(value)) return null;
  const { id, name, platform, osVersion, clientVersion } = value;
  if (typeof id !== "string" || !id) return null;
  if (typeof name !== "string") return null;
  if (typeof platform !== "string") return null;
  if (typeof osVersion !== "string") return null;
  if (typeof clientVersion !== "string") return null;
  return { id, name, platform, osVersion, clientVersion };
}

function parseSession(value: unknown): AccountSession | null {
  if (!isRecord(value)) return null;
  const { validatedAt, serverOffset, offlineValidUntil, graceUntil } = value;
  if (typeof validatedAt !== "number" || typeof serverOffset !== "number") return null;
  if (typeof offlineValidUntil !== "number" || typeof graceUntil !== "number") return null;
  return { validatedAt, serverOffset, offlineValidUntil, graceUntil };
}

function parseAccountInfo(value: unknown): { emailMasked: string; state: 1 | 2 } | null {
  if (!isRecord(value)) return null;
  const { emailMasked, state } = value;
  if (typeof emailMasked !== "string" || !emailMasked) return null;
  if (state !== 1 && state !== 2) return null;
  return { emailMasked, state };
}

function parsePending(value: unknown): AccountPending | null {
  if (!isRecord(value)) return null;
  const { requestId, startedAt } = value;
  if (typeof requestId !== "string" || !requestId) return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  return { requestId, startedAt };
}

function parseSeat(value: unknown): { used: number; limit: number } | null {
  if (!isRecord(value)) return null;
  const { used, limit } = value;
  if (typeof used !== "number" || typeof limit !== "number") return null;
  return { used, limit };
}

/** 严格校验版本与必需字段；任何一项不认识都返回 null，由调用方回退。 */
export function parseAccount(raw: unknown): StoredAccount | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== VERSION) return null;
  const device = parseDevice(raw.device);
  if (!device) return null;
  if (typeof raw.machineKey !== "string" || !/^[a-f0-9]{64}$/i.test(raw.machineKey)) return null;
  const token = raw.token === null || typeof raw.token === "string" ? raw.token : null;
  const expiresAt = typeof raw.expiresAt === "number" ? raw.expiresAt : null;
  return {
    version: VERSION,
    token,
    expiresAt,
    account: parseAccountInfo(raw.account),
    session: parseSession(raw.session),
    seat: parseSeat(raw.seat),
    device,
    machineKey: raw.machineKey.toLowerCase(),
    pending: parsePending(raw.pending),
  };
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

/** 读盘并解密；损坏 / 解密失败都保留设备身份，只清会话。 */
export async function loadAccount(deps: StoreDeps, fallback: AccountFallback): Promise<LoadResult> {
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  let text: string;
  try {
    text = await read(deps.file);
  } catch (error) {
    return {
      account: emptyAccount(fallback),
      token: null,
      problem: isMissing(error) ? "missing" : "corrupt",
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { account: emptyAccount(fallback), token: null, problem: "corrupt" };
  }

  const account = parseAccount(raw);
  if (!account) return { account: emptyAccount(fallback), token: null, problem: "corrupt" };

  // 有令牌但没有完整会话 = 上次写到一半 / 被外部改过：按未登录处理
  if (!account.token || !account.account || !account.session || !account.expiresAt) {
    return { account: clearSession(account), token: null, problem: "none" };
  }

  if (!deps.crypto.isEncryptionAvailable()) {
    return { account: clearSession(account), token: null, problem: "no-crypto" };
  }

  try {
    const token = deps.crypto.decryptString(Buffer.from(account.token, "base64"));
    if (!token) throw new Error("empty token");
    return { account, token, problem: "none" };
  } catch {
    return { account: clearSession(account), token: null, problem: "decrypt" };
  }
}

/** 写盘：令牌加密后存 base64；POSIX 上文件权限 0600。 */
export async function saveAccount(
  deps: StoreDeps,
  account: StoredAccount,
  token: string | null,
): Promise<void> {
  let stored = account;
  if (token) {
    if (!deps.crypto.isEncryptionAvailable()) throw new Error("safeStorage unavailable");
    stored = { ...account, token: deps.crypto.encryptString(token).toString("base64") };
  } else {
    stored = { ...account, token: null };
  }
  const write = deps.writeFile ?? writeFileAtomic;
  const mode = (deps.platform ?? process.platform) === "win32" ? undefined : 0o600;
  await write(deps.file, new TextEncoder().encode(JSON.stringify(stored, null, 2)), { mode });
}

/** 退出登录 / 令牌失效：只清会话，保留 deviceId 与 machineKey。 */
export function clearSession(account: StoredAccount): StoredAccount {
  return {
    ...account,
    token: null,
    expiresAt: null,
    account: null,
    session: null,
    seat: null,
    pending: null,
  };
}

export function withSession(
  account: StoredAccount,
  input: {
    expiresAt: number;
    account: { emailMasked: string; state: 1 | 2 };
    session: AccountSession;
    seat: { used: number; limit: number } | null;
    device?: AccountDevice;
  },
): StoredAccount {
  return {
    ...account,
    expiresAt: input.expiresAt,
    account: input.account,
    session: input.session,
    seat: input.seat,
    device: input.device ?? account.device,
    pending: null,
  };
}

export function withPending(account: StoredAccount, pending: AccountPending): StoredAccount {
  return { ...account, pending };
}

export function clearPending(account: StoredAccount): StoredAccount {
  return { ...account, pending: null };
}
