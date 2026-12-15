import { describe, expect, it } from "vitest";
import {
  accountErrorKind,
  computeAccountPhase,
  DAY_SECONDS,
  daysLeft,
  effectiveNowSec,
  isClockRolledBack,
} from "./phase";

const validatedAt = 1_800_000_000;
const base = {
  nowMs: validatedAt * 1000,
  serverOffsetSec: 0,
  validatedAt,
  offlineValidUntil: validatedAt + 30 * DAY_SECONDS,
  graceUntil: validatedAt + 37 * DAY_SECONDS,
  locked: false,
};

function at(secondsAfterValidation: number) {
  return { ...base, nowMs: (validatedAt + secondsAfterValidation) * 1000 };
}

describe("账号相位", () => {
  it("校验当天是全功能", () => {
    expect(computeAccountPhase(base)).toBe("ok");
  });

  it("第 30 天整仍是全功能（含端点）", () => {
    expect(computeAccountPhase(at(30 * DAY_SECONDS))).toBe("ok");
  });

  it("第 30 天之后进入宽限", () => {
    expect(computeAccountPhase(at(30 * DAY_SECONDS + 1))).toBe("grace");
  });

  it("第 37 天整仍是宽限（含端点）", () => {
    expect(computeAccountPhase(at(37 * DAY_SECONDS))).toBe("grace");
  });

  it("第 37 天之后只读", () => {
    expect(computeAccountPhase(at(37 * DAY_SECONDS + 1))).toBe("readOnly");
  });

  it("锁定优先于任何时间计算", () => {
    expect(computeAccountPhase({ ...base, locked: true })).toBe("locked");
  });

  it("没有完整会话时按只读处理", () => {
    expect(
      computeAccountPhase({ ...base, validatedAt: null, offlineValidUntil: null, graceUntil: null }),
    ).toBe("readOnly");
  });

  it("服务端时间偏移参与计算", () => {
    const input = { ...at(30 * DAY_SECONDS + 1), serverOffsetSec: -DAY_SECONDS };
    expect(computeAccountPhase(input)).toBe("ok");
    expect(effectiveNowSec(input)).toBe(validatedAt + 30 * DAY_SECONDS + 1 - DAY_SECONDS);
  });

  it("daysLeft 向上取整，只读后为 0", () => {
    expect(daysLeft(at(0))).toBe(37);
    expect(daysLeft(at(36 * DAY_SECONDS))).toBe(1);
    expect(daysLeft(at(37 * DAY_SECONDS))).toBe(0);
    expect(daysLeft(at(40 * DAY_SECONDS))).toBe(0);
    expect(daysLeft({ ...base, graceUntil: null })).toBeNull();
  });

  it("回拨超过 1 天才判定为明显回拨", () => {
    expect(isClockRolledBack(at(-DAY_SECONDS))).toBe(false);
    expect(isClockRolledBack(at(-DAY_SECONDS - 1))).toBe(true);
    expect(isClockRolledBack({ ...base, validatedAt: null })).toBe(false);
  });
});

describe("错误码映射", () => {
  it("覆盖桌面端会遇到的码", () => {
    expect(accountErrorKind(1003)).toBe("rateLimited");
    expect(accountErrorKind(2005)).toBe("disabled");
    expect(accountErrorKind(2008)).toBe("expired");
    expect(accountErrorKind(2009)).toBe("expired");
    expect(accountErrorKind(2010)).toBe("deviceFull");
    expect(accountErrorKind(2011)).toBe("unbound");
    expect(accountErrorKind(2012)).toBe("codeExpired");
    expect(accountErrorKind(2013)).toBe("codeWrong");
    expect(accountErrorKind(2014)).toBe("codeExpired");
    expect(accountErrorKind(5000)).toBe("server");
    expect(accountErrorKind(1001)).toBe("generic");
    expect(accountErrorKind(null)).toBe("generic");
  });
});
