import { describe, expect, it } from "vitest";
import type { BytesResult, RequestOptions } from "../net/client";
import {
  AccountApiError,
  exchange,
  latest,
  logout,
  validate,
  type AccountApiDeps,
  type RequestJson,
} from "./api";

function bytes(data: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(data));
}

function envelope(data: unknown, code = 0): BytesResult {
  return { url: "https://api.example/x", status: 200, headers: {}, bytes: bytes({ code, msg: "x", data }) };
}

interface Call {
  url: string;
  options: RequestOptions;
}

function fake(handler: (url: string, options: RequestOptions) => BytesResult): {
  deps: AccountApiDeps;
  calls: Call[];
} {
  const calls: Call[] = [];
  const request: RequestJson = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options);
  };
  return { deps: { baseUrl: "https://api.sqraft.design/", request }, calls };
}

/** 线上形状是 snake_case；兑换 / 校验在 api.ts 里归一化成 camelCase。 */
const exchangeWire = {
  token: "raw-token",
  token_type: "Bearer",
  expires_at: 1_801_908_000,
  account: { email_masked: "w***@qq.com", state: 1 },
  device: {
    id: "device-1",
    name: "Studio",
    platform: "macos",
    os_version: "14.5",
    client_version: "0.1.5",
    last_seen_at: 1_796_724_000,
  },
  seat: { used: 2, limit: 3 },
};

describe("账号接口", () => {
  it("兑换用 POST 表单，字段平铺，不带 Authorization", async () => {
    const { deps, calls } = fake(() => envelope(exchangeWire));
    const result = await exchange(deps, {
      requestId: "req-1",
      code: "123456",
      deviceId: "device-1",
      machineKey: "a".repeat(64),
      name: "Studio",
      platform: "macos",
      osVersion: "14.5",
      clientVersion: "0.1.5",
    });

    expect(result.token).toBe("raw-token");
    expect(result.expiresAt).toBe(1_801_908_000);
    expect(result.account).toEqual({ emailMasked: "w***@qq.com", state: 1 });
    expect(result.device.osVersion).toBe("14.5");
    expect(result.seat.used).toBe(2);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.sqraft.design/api/front/auth/handoff/exchange");
    expect(call.options.method).toBe("POST");
    expect(call.options.headers?.["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(call.options.headers?.authorization).toBeUndefined();
    expect(call.options.signal).toBeInstanceOf(AbortSignal);
    expect(call.options.policy?.(new URL("https://api.sqraft.design/x"))).toBe(true);
    expect(call.options.policy?.(new URL("https://other.example/x"))).toBe(false);
    const form = new URLSearchParams(String(call.options.body));
    expect(form.get("request_id")).toBe("req-1");
    expect(form.get("code")).toBe("123456");
    expect(form.get("machine_key")).toBe("a".repeat(64));
  });

  it("校验带 Bearer，空表单", async () => {
    const validateWire = {
      server_time: 1_796_724_000,
      account: { email_masked: "w***@qq.com", state: 1 },
      session: { validated_at: 1_796_724_000, offline_valid_until: 1_799_316_000, grace_until: 1_799_920_800 },
      device: exchangeWire.device,
      seat: { used: 2, limit: 3 },
    };
    const { deps, calls } = fake(() => envelope(validateWire));
    const result = await validate(deps, "raw-token");
    expect(result.serverTime).toBe(1_796_724_000);
    expect(result.account.emailMasked).toBe("w***@qq.com");
    expect(result.session).toEqual({
      validatedAt: 1_796_724_000,
      offlineValidUntil: 1_799_316_000,
      graceUntil: 1_799_920_800,
    });
    expect(result.device.clientVersion).toBe("0.1.5");
    expect(calls[0]!.url).toBe("https://api.sqraft.design/api/front/auth/session/validate");
    expect(calls[0]!.options.headers?.authorization).toBe("Bearer raw-token");
    expect(calls[0]!.options.body).toBe("");
  });

  it("登出带 Bearer", async () => {
    const { deps, calls } = fake(() => envelope(null));
    await logout(deps, "raw-token");
    expect(calls[0]!.url).toBe("https://api.sqraft.design/api/front/auth/logout");
    expect(calls[0]!.options.headers?.authorization).toBe("Bearer raw-token");
  });

  it("清单是 GET，data 为 null 时返回 null", async () => {
    const { deps, calls } = fake(() => envelope(null));
    expect(await latest(deps)).toBeNull();
    expect(calls[0]!.url).toBe("https://api.sqraft.design/api/front/meta/latest");
    expect(calls[0]!.options.method).toBeUndefined();
  });

  it("业务错误抛 AccountApiError，带 code 与 data", async () => {
    const { deps } = fake(() => envelope({ used: 3, limit: 3 }, 2010));
    await expect(
      exchange(deps, {
        requestId: "req-1",
        code: "123456",
        deviceId: "device-1",
        machineKey: "a".repeat(64),
        name: "Studio",
        platform: "macos",
        osVersion: "14.5",
        clientVersion: "0.1.5",
      }),
    ).rejects.toMatchObject({ code: 2010, data: { used: 3, limit: 3 } });
  });

  it("HTTP 非 200 与非法 JSON 都按无 code 的失败处理", async () => {
    const notOk = fake(() => ({ url: "x", status: 500, headers: {}, bytes: bytes({}) }));
    await expect(latest(notOk.deps)).rejects.toBeInstanceOf(AccountApiError);

    const badJson = fake(() => ({ url: "x", status: 200, headers: {}, bytes: new TextEncoder().encode("nope") }));
    await expect(latest(badJson.deps)).rejects.toMatchObject({ code: null });
  });
});
