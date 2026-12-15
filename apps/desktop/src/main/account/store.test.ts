import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearSession,
  emptyAccount,
  loadAccount,
  saveAccount,
  withPending,
  withSession,
  type AccountFallback,
  type StoreDeps,
} from "./store";
import type { CryptoPort, StoredAccount } from "./types";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sqraft-account-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const fallback: AccountFallback = {
  device: {
    id: "device-1",
    name: "Studio",
    platform: "macos",
    osVersion: "14.5",
    clientVersion: "0.1.5",
  },
  machineKey: "a".repeat(64),
};

const fakeCrypto: CryptoPort = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
  decryptString: (cipher) => {
    const text = cipher.toString("utf8");
    if (!text.startsWith("enc:")) throw new Error("bad cipher");
    return text.slice(4);
  },
};

function deps(file: string, crypto: CryptoPort = fakeCrypto): StoreDeps {
  return { file, crypto };
}

function signedIn(account: StoredAccount): StoredAccount {
  return withSession(account, {
    expiresAt: 1_801_000_000,
    account: { emailMasked: "w***@qq.com", state: 1 },
    seat: { used: 2, limit: 3 },
    session: {
      validatedAt: 1_800_000_000,
      serverOffset: -3,
      offlineValidUntil: 1_802_592_000,
      graceUntil: 1_803_196_800,
    },
  });
}

describe("account.json 读写", () => {
  it("文件不存在时返回空账号", async () => {
    const dir = await tempDir();
    const result = await loadAccount(deps(join(dir, "account.json")), fallback);
    expect(result.problem).toBe("missing");
    expect(result.token).toBeNull();
    expect(result.account.device.id).toBe("device-1");
  });

  it("写入后能读回令牌、会话与 pending", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    const account = withPending(signedIn(emptyAccount(fallback)), {
      requestId: "req-1",
      startedAt: 1_800_000_000_000,
    });
    await saveAccount(deps(file), account, "raw-token");

    const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(raw.token).toBe(Buffer.from("enc:raw-token").toString("base64"));
    expect(raw.version).toBe(1);

    const loaded = await loadAccount(deps(file), fallback);
    expect(loaded.problem).toBe("none");
    expect(loaded.token).toBe("raw-token");
    expect(loaded.account.account?.emailMasked).toBe("w***@qq.com");
    expect(loaded.account.pending?.requestId).toBe("req-1");
  });

  it("POSIX 上文件权限是 0600", async () => {
    if (process.platform === "win32") return;
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await saveAccount(deps(file), emptyAccount(fallback), null);
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it("登出只清会话，保留设备身份", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await saveAccount(deps(file), signedIn(emptyAccount(fallback)), "raw-token");
    const cleared = clearSession(emptyAccount(fallback));
    await saveAccount(deps(file), cleared, null);

    const loaded = await loadAccount(deps(file), fallback);
    expect(loaded.token).toBeNull();
    expect(loaded.account.device.id).toBe("device-1");
    expect(loaded.account.machineKey).toBe("a".repeat(64));
    expect(loaded.account.account).toBeNull();
    expect(loaded.account.session).toBeNull();
  });

  it("JSON 损坏时回退到设备身份", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await writeFile(file, "{ not json");
    const result = await loadAccount(deps(file), fallback);
    expect(result.problem).toBe("corrupt");
    expect(result.token).toBeNull();
    expect(result.account.device.id).toBe("device-1");
  });

  it("版本不认识时按损坏处理", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await writeFile(file, JSON.stringify({ version: 99, token: null }));
    const result = await loadAccount(deps(file), fallback);
    expect(result.problem).toBe("corrupt");
  });

  it("解密失败时清会话、保留设备身份", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await saveAccount(deps(file), signedIn(emptyAccount(fallback)), "raw-token");

    const broken: CryptoPort = {
      ...fakeCrypto,
      decryptString: () => {
        throw new Error("cannot decrypt");
      },
    };
    const result = await loadAccount(deps(file, broken), fallback);
    expect(result.problem).toBe("decrypt");
    expect(result.token).toBeNull();
    expect(result.account.device.id).toBe("device-1");
    expect(result.account.session).toBeNull();
  });

  it("钥匙串不可用时不解密，按未登录处理", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    await saveAccount(deps(file), signedIn(emptyAccount(fallback)), "raw-token");

    const unavailable: CryptoPort = {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from(""),
      decryptString: () => "",
    };
    const result = await loadAccount(deps(file, unavailable), fallback);
    expect(result.problem).toBe("no-crypto");
    expect(result.token).toBeNull();
    expect(result.account.device.id).toBe("device-1");
  });

  it("有令牌但没有会话时按未登录处理", async () => {
    const dir = await tempDir();
    const file = join(dir, "account.json");
    const account = emptyAccount(fallback);
    await saveAccount(deps(file), account, "raw-token");

    const result = await loadAccount(deps(file), fallback);
    expect(result.problem).toBe("none");
    expect(result.token).toBeNull();
  });
});
