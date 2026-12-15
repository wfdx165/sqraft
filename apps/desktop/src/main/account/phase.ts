/**
 * 账号相位与错误码映射（纯函数，不碰 Electron / 文件系统）。
 *
 * 30 + 7 天由客户端计算：服务端只在校验时给 `offlineValidUntil` 与 `graceUntil`，
 * 之后是否只读只能靠本地时间与这两个截止点比较（设备可能几十天没联网）。
 */
import type { AccountErrorKind, AccountPhase } from "../../shared/ipc";

export const DAY_SECONDS = 86_400;

export interface PhaseInput {
  /** 本地时间（毫秒） */
  nowMs: number;
  /** server_time - 收到响应时的本地时间（秒） */
  serverOffsetSec: number;
  validatedAt: number | null;
  offlineValidUntil: number | null;
  graceUntil: number | null;
  locked: boolean;
}

/** 校正后的「现在」：本地时间 + 服务端偏移。 */
export function effectiveNowSec(input: Pick<PhaseInput, "nowMs" | "serverOffsetSec">): number {
  return Math.floor(input.nowMs / 1000) + Math.round(input.serverOffsetSec);
}

/**
 * 锁定优先；没有完整会话时按只读处理（调用方应同时看 `signedIn`）。
 * 边界含端点：`now <= offlineValidUntil` 仍是全功能。
 */
export function computeAccountPhase(input: PhaseInput): AccountPhase {
  if (input.locked) return "locked";
  if (!input.validatedAt || !input.offlineValidUntil || !input.graceUntil) return "readOnly";
  const now = effectiveNowSec(input);
  if (now <= input.offlineValidUntil) return "ok";
  if (now <= input.graceUntil) return "grace";
  return "readOnly";
}

/** 距只读的天数（向上取整）；没有会话时为 null，只读后为 0。 */
export function daysLeft(input: PhaseInput): number | null {
  if (!input.graceUntil) return null;
  const remaining = input.graceUntil - effectiveNowSec(input);
  return Math.max(0, Math.ceil(remaining / DAY_SECONDS));
}

/**
 * 明显回拨：校正后的时间比上次校验时间早超过 1 天。
 * 1 天以内视为时区 / 夏令时 / 手动微调，夹到 `validatedAt` 即可。
 */
export function isClockRolledBack(input: PhaseInput): boolean {
  if (!input.validatedAt) return false;
  return effectiveNowSec(input) < input.validatedAt - DAY_SECONDS;
}

/** API `code` → 界面语义。网络失败没有 code，由调用方映射成 `offline`。 */
export function accountErrorKind(code: number | null): AccountErrorKind {
  switch (code) {
    case 1003:
      return "rateLimited";
    case 2005:
      return "disabled";
    case 2008:
    case 2009:
      return "expired";
    case 2010:
      return "deviceFull";
    case 2011:
      return "unbound";
    case 2012:
    case 2014:
      return "codeExpired";
    case 2013:
      return "codeWrong";
    case 5000:
      return "server";
    default:
      return "generic";
  }
}
