import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "../../shared/ipc";

const mocks = vi.hoisted(() => ({
  userData: "",
  window: null as null | {
    isDestroyed: () => boolean;
    webContents: { send: ReturnType<typeof vi.fn> };
    on: ReturnType<typeof vi.fn>;
  },
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  autoApprove: true,
  transitions: [] as Array<{ id: number; reason: string; ok: boolean }>,
  api: {
    exchange: vi.fn(),
    validate: vi.fn(),
    logout: vi.fn(),
    latest: vi.fn(),
  },
  subscribe: vi.fn(),
  syncMcp: vi.fn(async (_state: { signedIn: boolean; locked: boolean }) => {}),
  openExternal: vi.fn(async () => {}),
}));

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "0.1.5",
    getPath: () => mocks.userData,
    on: vi.fn(),
  },
  BrowserWindow: { getAllWindows: () => (mocks.window ? [mocks.window] : []) },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, fn),
    on: (channel: string, fn: (...args: unknown[]) => unknown) => mocks.listeners.set(channel, fn),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (cipher: Buffer) => {
      const text = cipher.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("bad cipher");
      return text.slice(4);
    },
  },
  shell: { openExternal: mocks.openExternal },
}));

vi.mock("../mcp", () => ({ syncMcpWithAccount: mocks.syncMcp }));
vi.mock("../recent-state", () => ({ requestOpen: vi.fn(() => true) }));
vi.mock("../net/client", () => ({ requestBytes: vi.fn(), requestStream: vi.fn() }));
vi.mock("./api", () => {
  class AccountApiError extends Error {
    constructor(
      readonly code: number | null,
      readonly data: unknown = null,
    ) {
      super(`account api error ${code ?? "network"}`);
      this.name = "AccountApiError";
    }
  }
  return {
    AccountApiError,
    exchange: mocks.api.exchange,
    validate: mocks.api.validate,
    logout: mocks.api.logout,
    latest: mocks.api.latest,
  };
});
vi.mock("./events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./events")>();
  return { ...actual, subscribe: mocks.subscribe };
});
vi.mock("./device", () => ({
  defaultDeviceEnv: () => ({}),
  resolveDeviceIdentity: async () => ({
    device: { id: "dev-1", name: "Studio", platform: "macos", osVersion: "14.5", clientVersion: "0.1.5" },
    machineKey: "a".repeat(64),
  }),
}));

type Controller = typeof import("./index");
let controller: Controller;
let dir: string;

const DAY = 86_400;

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function wireDevice() {
  return {
    id: "dev-1",
    name: "Studio",
    platform: "macos",
    osVersion: "14.5",
    clientVersion: "0.1.5",
    lastSeenAt: nowSec(),
  };
}

function exchangeData(state: 1 | 2 = 1) {
  return {
    token: "raw-token",
    tokenType: "Bearer",
    expiresAt: nowSec() + 60 * DAY,
    account: { emailMasked: "w***@qq.com", state },
    device: wireDevice(),
    seat: { used: 1, limit: 3 },
  };
}

function validateData(state: 1 | 2 = 1) {
  const now = nowSec();
  return {
    serverTime: now,
    account: { emailMasked: "w***@qq.com", state },
    session: { validatedAt: now, offlineValidUntil: now + 30 * DAY, graceUntil: now + 37 * DAY },
    device: wireDevice(),
    seat: { used: 1, limit: 3 },
  };
}

function writeStoredAccount(overrides: { state?: 1 | 2; validatedAt?: number } = {}): void {
  const now = nowSec();
  const validatedAt = overrides.validatedAt ?? now;
  const stored = {
    version: 1,
    token: Buffer.from("enc:raw-token", "utf8").toString("base64"),
    expiresAt: now + 60 * DAY,
    account: { emailMasked: "w***@qq.com", state: overrides.state ?? 1 },
    session: {
      validatedAt,
      serverOffset: 0,
      offlineValidUntil: validatedAt + 30 * DAY,
      graceUntil: validatedAt + 37 * DAY,
    },
    seat: { used: 1, limit: 3 },
    device: { id: "dev-1", name: "Studio", platform: "macos", osVersion: "14.5", clientVersion: "0.1.5" },
    machineKey: "a".repeat(64),
    pending: null,
  };
  writeFileSync(join(mocks.userData, "account.json"), JSON.stringify(stored), "utf8");
}

function idleSubscribe(
  _deps: unknown,
  _token: string,
  _onRevoke: unknown,
  signal: AbortSignal,
  _onOpen?: () => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

async function login(): Promise<void> {
  mocks.api.exchange.mockResolvedValue(exchangeData());
  mocks.api.validate.mockResolvedValue(validateData());
  await controller.initAccount();
  await controller.beginLogin();
  const result = await controller.submitCode("123456");
  expect(result.ok).toBe(true);
  // acceptExchange 之后会立刻排一次 validate，等它彻底落定
  await controller.validateNow();
}

beforeEach(async () => {
  vi.useRealTimers();
  dir = mkdtempSync(join(tmpdir(), "sqraft-account-controller-"));
  mocks.userData = dir;
  mocks.autoApprove = true;
  mocks.transitions = [];
  mocks.handlers.clear();
  mocks.listeners.clear();
  mocks.api.exchange.mockReset();
  mocks.api.validate.mockReset();
  mocks.api.logout.mockReset();
  mocks.api.latest.mockReset();
  mocks.syncMcp.mockReset();
  mocks.syncMcp.mockImplementation(async () => {});
  mocks.openExternal.mockReset();
  mocks.openExternal.mockImplementation(async () => {});
  mocks.subscribe.mockReset();
  mocks.subscribe.mockImplementation(idleSubscribe);

  mocks.window = {
    isDestroyed: () => false,
    webContents: {
      send: vi.fn((channel: string, payload: unknown) => {
        if (channel !== CHANNELS.accountTransition) return;
        const request = payload as { id: number; reason: string };
        const record = { id: request.id, reason: request.reason, ok: mocks.autoApprove };
        mocks.transitions.push(record);
        if (mocks.autoApprove) {
          queueMicrotask(() => {
            mocks.listeners.get(CHANNELS.accountTransitionResult)?.({}, { id: request.id, ok: true });
          });
        }
      }),
    },
    on: vi.fn(),
  };

  vi.resetModules();
  controller = await import("./index");
  controller.registerAccountChannels();
});

afterEach(() => {
  controller?.shutdownAccount();
  vi.useRealTimers();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("账号控制器：登录与转场", () => {
  it("兑换成功后进入工作台、启动 MCP", async () => {
    await login();
    expect(controller.accountSnapshot().view.signedIn).toBe(true);
    expect(controller.accountSnapshot().view.emailMasked).toBe("w***@qq.com");
    expect(mocks.syncMcp).toHaveBeenCalledWith({ signedIn: true, locked: false });
    const exchangeCall = mocks.api.exchange.mock.calls[0]!;
    expect(exchangeCall[1]).toMatchObject({ code: "123456", platform: "macos", machineKey: "a".repeat(64) });
  });

  it("转场 60 秒超时按取消处理：logout 不返回成功、不清会话", async () => {
    await login();
    vi.useFakeTimers();
    mocks.autoApprove = false;
    const pending = controller.logout();
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toBeNull();
    expect(controller.accountSnapshot().view.signedIn).toBe(true);
    expect(mocks.api.logout).not.toHaveBeenCalled();
  });

  it("取消保存回执（ok=false）时解绑不清本地会话", async () => {
    await login();
    mocks.autoApprove = false;
    const { AccountApiError } = await import("./api");
    mocks.api.validate.mockRejectedValueOnce(new AccountApiError(2011));
    const pending = controller.retry();
    await vi.waitFor(() => expect(mocks.transitions).toHaveLength(1));
    expect(mocks.transitions[0]?.reason).toBe("unbound");
    mocks.listeners.get(CHANNELS.accountTransitionResult)?.({}, { id: mocks.transitions[0]!.id, ok: false });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(controller.accountSnapshot().view.signedIn).toBe(true);
  });

  it("确认转场后 2009 清会话并回登录门，停 MCP", async () => {
    await login();
    const { AccountApiError } = await import("./api");
    mocks.api.validate.mockRejectedValueOnce(new AccountApiError(2009));
    const result = await controller.retry();
    expect(result.ok).toBe(false);
    const snapshot = controller.accountSnapshot();
    expect(snapshot.view.signedIn).toBe(false);
    expect(snapshot.login.errorKind).toBe("expired");
    expect(mocks.syncMcp).toHaveBeenCalledWith({ signedIn: false, locked: false });
  });

  it("手动联网检查网络失败返回 offline，保持会话不误报成功", async () => {
    await login();
    mocks.api.validate.mockRejectedValueOnce(new Error("network down"));
    const result = await controller.retry();
    expect(result.ok).toBe(false);
    expect(result.error).toBe("offline");
    expect(controller.accountSnapshot().view.signedIn).toBe(true);
  });

  it("登出 API 失败仍清本地会话", async () => {
    await login();
    mocks.api.logout.mockRejectedValueOnce(new Error("network down"));
    const result = await controller.logout();
    expect(result.ok).toBe(true);
    expect(controller.accountSnapshot().view.signedIn).toBe(false);
  });

  it("启动锁定 → 重新检查解锁：恢复 6 小时定时校验与 MCP", async () => {
    writeStoredAccount({ state: 2 });
    mocks.api.validate.mockResolvedValue(validateData(1));
    await controller.initAccount();
    expect(controller.accountSnapshot().view.phase).toBe("locked");
    mocks.syncMcp.mockClear();
    mocks.api.validate.mockClear();

    vi.useFakeTimers();
    const result = await controller.retry();
    expect(result.ok).toBe(true);
    expect(controller.accountSnapshot().view.phase).toBe("ok");
    expect(mocks.syncMcp).toHaveBeenCalledWith({ signedIn: true, locked: false });
    expect(mocks.api.validate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(mocks.api.validate).toHaveBeenCalledTimes(2);
  });
});
