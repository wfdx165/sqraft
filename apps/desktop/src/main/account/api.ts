/**
 * 桌面端账号接口：兑换 / 校验 / 登出 / 更新清单。
 *
 * 只按信封 `code` 决策，不解析 `msg`；请求体一律 `application/x-www-form-urlencoded`。
 * 这里不 import electron，也不直接 import `net/client` 的运行时代码——
 * 宿主注入 `request`（生产是 `requestBytes`），测试注入假实现。
 */
import type { BytesResult, RequestOptions } from "../net/client";
import { sameOriginPolicy } from "../net/same-origin";

export type RequestJson = (url: string, options: RequestOptions & { maxBytes?: number }) => Promise<BytesResult>;

export class AccountApiError extends Error {
  constructor(
    readonly code: number | null,
    readonly data: unknown = null,
  ) {
    super(`account api error ${code ?? "network"}`);
    this.name = "AccountApiError";
  }
}

export interface AccountApiDeps {
  baseUrl: string;
  request: RequestJson;
}

export interface ExchangeInput {
  requestId: string;
  code: string;
  deviceId: string;
  machineKey: string;
  name: string;
  platform: string;
  osVersion: string;
  clientVersion: string;
}

export interface AccountInfo {
  emailMasked: string;
  state: 1 | 2;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: string;
  osVersion: string;
  clientVersion: string;
  lastSeenAt: number;
}

export interface SeatInfo {
  used: number;
  limit: number;
}

export interface ExchangeData {
  token: string;
  tokenType: string;
  expiresAt: number;
  account: AccountInfo;
  device: DeviceInfo;
  seat: SeatInfo;
}

export interface ValidateData {
  serverTime: number;
  account: AccountInfo;
  session: {
    validatedAt: number;
    offlineValidUntil: number;
    graceUntil: number;
  };
  device: DeviceInfo;
  seat: SeatInfo;
}

/**
 * 线上接口用 snake_case（Go 的 json tag），内部一律 camelCase。
 * 兑换 / 校验都在这一层归一化，上层不接触线格式。
 */
interface WireAccount {
  email_masked: string;
  state: 1 | 2;
}

interface WireDevice {
  id: string;
  name: string;
  platform: string;
  os_version?: string;
  client_version?: string;
  last_seen_at?: number;
}

interface WireSeat {
  used: number;
  limit: number;
}

interface WireExchange {
  token: string;
  token_type: string;
  expires_at: number;
  account: WireAccount;
  device: WireDevice;
  seat: WireSeat;
}

interface WireValidate {
  server_time: number;
  account: WireAccount;
  session: {
    validated_at: number;
    offline_valid_until: number;
    grace_until: number;
  };
  device: WireDevice;
  seat: WireSeat;
}

function normalizeAccount(wire: WireAccount): AccountInfo {
  return { emailMasked: wire.email_masked, state: wire.state };
}

function normalizeDevice(wire: WireDevice): DeviceInfo {
  return {
    id: wire.id,
    name: wire.name,
    platform: wire.platform,
    osVersion: wire.os_version ?? "",
    clientVersion: wire.client_version ?? "",
    lastSeenAt: wire.last_seen_at ?? 0,
  };
}

/** 更新清单（原始 API 形状，Unix 秒；适配成 `LatestManifest` 在 06）。 */
export interface LatestData {
  version: string;
  published_at: number;
  notes: string | null;
  min_os: string | null;
  assets: Record<string, { url: string; size?: number; sha256: string }>;
}

const MAX_RESPONSE_BYTES = 256 * 1024;
/** 整个请求（含响应体读取）的总超时：响应头回来但 body 卡住也不能挂死登录 / 校验。 */
export const ACCOUNT_REQUEST_TIMEOUT_MS = 20_000;

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

function parseEnvelope<T>(result: BytesResult): T | null {
  if (result.status !== 200) throw new AccountApiError(null);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(result.bytes));
  } catch {
    throw new AccountApiError(null);
  }
  if (!json || typeof json !== "object") throw new AccountApiError(null);
  const record = json as { code?: unknown; data?: unknown };
  if (typeof record.code !== "number") throw new AccountApiError(null);
  if (record.code !== 0) throw new AccountApiError(record.code, record.data ?? null);
  return (record.data ?? null) as T | null;
}

async function postForm<T>(
  deps: AccountApiDeps,
  path: string,
  form: Record<string, string>,
  token?: string,
): Promise<T | null> {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const result = await deps.request(endpoint(deps.baseUrl, path), {
    method: "POST",
    body: new URLSearchParams(form).toString(),
    headers,
    maxBytes: MAX_RESPONSE_BYTES,
    signal: AbortSignal.timeout(ACCOUNT_REQUEST_TIMEOUT_MS),
    policy: sameOriginPolicy(deps.baseUrl),
  });
  return parseEnvelope<T>(result);
}

async function getJson<T>(deps: AccountApiDeps, path: string): Promise<T | null> {
  const result = await deps.request(endpoint(deps.baseUrl, path), {
    headers: { accept: "application/json" },
    maxBytes: MAX_RESPONSE_BYTES,
    signal: AbortSignal.timeout(ACCOUNT_REQUEST_TIMEOUT_MS),
    policy: sameOriginPolicy(deps.baseUrl),
  });
  return parseEnvelope<T>(result);
}

/** 兑换交接码：同时登记设备、占用席位。 */
export async function exchange(deps: AccountApiDeps, input: ExchangeInput): Promise<ExchangeData> {
  const data = await postForm<WireExchange>(deps, "/api/front/auth/handoff/exchange", {
    request_id: input.requestId,
    code: input.code,
    device_id: input.deviceId,
    machine_key: input.machineKey,
    name: input.name,
    platform: input.platform,
    os_version: input.osVersion,
    client_version: input.clientVersion,
  });
  if (!data) throw new AccountApiError(null);
  return {
    token: data.token,
    tokenType: data.token_type,
    expiresAt: data.expires_at,
    account: normalizeAccount(data.account),
    device: normalizeDevice(data.device),
    seat: data.seat,
  };
}

/** 唯一的续期入口：校验会话与设备，顺延 60 天。 */
export async function validate(deps: AccountApiDeps, token: string): Promise<ValidateData> {
  const data = await postForm<WireValidate>(deps, "/api/front/auth/session/validate", {}, token);
  if (!data) throw new AccountApiError(null);
  return {
    serverTime: data.server_time,
    account: normalizeAccount(data.account),
    session: {
      validatedAt: data.session.validated_at,
      offlineValidUntil: data.session.offline_valid_until,
      graceUntil: data.session.grace_until,
    },
    device: normalizeDevice(data.device),
    seat: data.seat,
  };
}

/** 删除当前会话；失败由调用方决定是否仍然本地登出。 */
export async function logout(deps: AccountApiDeps, token: string): Promise<void> {
  await postForm<unknown>(deps, "/api/front/auth/logout", {}, token);
}

/** 最新版本清单；`data = null` 表示清单不存在（不是错误）。 */
export async function latest(deps: AccountApiDeps): Promise<LatestData | null> {
  return getJson<LatestData>(deps, "/api/front/meta/latest");
}
