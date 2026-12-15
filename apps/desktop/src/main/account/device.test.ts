import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { normalizeHostname, resolveDeviceIdentity, type DeviceEnv } from "./device";

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function env(overrides: Partial<DeviceEnv> = {}): DeviceEnv {
  return {
    platform: "darwin",
    hostname: "Studio.local",
    username: "me",
    clientVersion: "0.1.5",
    osRelease: "23.5.0",
    run: async () => "",
    randomUUID: () => "00000000-0000-4000-8000-000000000001",
    ...overrides,
  };
}

describe("设备身份", () => {
  it("macOS 用 IOPlatformUUID 的哈希", async () => {
    const run = async (file: string): Promise<string> => {
      if (file === "ioreg") return '    "IOPlatformUUID" = "ABC-123"';
      if (file === "sw_vers") return "14.5\n";
      throw new Error(`unexpected ${file}`);
    };
    const identity = await resolveDeviceIdentity(env({ run }));
    expect(identity.machineKey).toBe(sha("abc-123"));
    expect(identity.device).toEqual({
      id: "00000000-0000-4000-8000-000000000001",
      name: "Studio",
      platform: "macos",
      osVersion: "14.5",
      clientVersion: "0.1.5",
    });
  });

  it("Windows 用 MachineGuid 的哈希，版本取 os.release()", async () => {
    const run = async (file: string): Promise<string> => {
      if (file === "reg") return "    MachineGuid    REG_SZ    ABC-123\n";
      throw new Error(`unexpected ${file}`);
    };
    const identity = await resolveDeviceIdentity(env({ platform: "win32", run, osRelease: "10.0.22631" }));
    expect(identity.machineKey).toBe(sha("abc-123"));
    expect(identity.device.platform).toBe("windows");
    expect(identity.device.osVersion).toBe("10.0.22631");
  });

  it("读取失败时退化为 hostname + 用户名 + platform", async () => {
    const run = async (): Promise<string> => {
      throw new Error("not available");
    };
    const identity = await resolveDeviceIdentity(env({ run }));
    expect(identity.machineKey).toBe(sha("Studio.local\nme\ndarwin"));
    expect(identity.device.osVersion).toBe("23.5.0");
  });

  it("主机名去掉 .local 后缀", () => {
    expect(normalizeHostname("MacBook-Pro.local")).toBe("MacBook-Pro");
    expect(normalizeHostname("MacBook-Pro.local.")).toBe("MacBook-Pro");
    expect(normalizeHostname("  ")).toBe("Sqraft");
  });
});
