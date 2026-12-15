/**
 * 账号模块的内部形状：只在本进程使用，不跨 IPC。
 * 渲染层可见的摘要在 `shared/ipc.ts` 的 `AccountView` / `LoginView`。
 */

export interface AccountDevice {
  id: string;
  name: string;
  /** API 枚举：`macos` / `windows` */
  platform: string;
  osVersion: string;
  clientVersion: string;
}

/** 服务端校验返回的离线窗口（Unix 秒）。 */
export interface AccountSession {
  validatedAt: number;
  /** server_time - 收到响应时的本地时间；用于校正本机时钟 */
  serverOffset: number;
  offlineValidUntil: number;
  graceUntil: number;
}

export interface AccountPending {
  requestId: string;
  /** 毫秒；5 分钟窗口 */
  startedAt: number;
}

/** `account.json` 的完整形状；`token` 是 safeStorage 密文的 base64。 */
export interface StoredAccount {
  version: 1;
  token: string | null;
  expiresAt: number | null;
  account: { emailMasked: string; state: 1 | 2 } | null;
  session: AccountSession | null;
  seat: { used: number; limit: number } | null;
  device: AccountDevice;
  machineKey: string;
  pending: AccountPending | null;
}

/**
 * safeStorage 的最小端口：主进程注入真实实现，测试注入假实现。
 * 不直接 import electron，账号存储才能在 Node 下完整测试。
 */
export interface CryptoPort {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

/** 读取 `account.json` 的结果：problem 只用于日志，不直接展示。 */
export type LoadProblem = "none" | "missing" | "corrupt" | "decrypt" | "no-crypto";
