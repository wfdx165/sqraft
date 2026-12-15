/**
 * 设备身份：deviceId、机器标识哈希、主机名与系统版本。
 *
 * 机器标识只用于「同一台机器重装后复用席位」，不上传 MAC / 磁盘序列号。
 * 读取失败不阻断登录：退化为 hostname + 用户名 + platform 的哈希，
 * 最坏情况是重装后多占一个席位，用户可以在网页解绑。
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { hostname, release, userInfo } from "node:os";

export type RunCommand = (file: string, args: string[]) => Promise<string>;

/** 默认执行器：2 秒超时，Windows 不弹控制台窗口。 */
export function runCommand(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 2_000, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

export interface DeviceEnv {
  platform: NodeJS.Platform;
  hostname: string;
  username: string;
  clientVersion: string;
  /** `os.release()`：macOS 的兜底、Windows 的唯一来源 */
  osRelease: string;
  run: RunCommand;
  randomUUID: () => string;
}

export interface DeviceIdentity {
  device: {
    id: string;
    name: string;
    platform: string;
    osVersion: string;
    clientVersion: string;
  };
  /** 64 位小写十六进制 */
  machineKey: string;
}

export function defaultDeviceEnv(clientVersion: string): DeviceEnv {
  return {
    platform: process.platform,
    hostname: hostname(),
    username: safeUsername(),
    clientVersion,
    osRelease: release(),
    run: runCommand,
    randomUUID,
  };
}

function safeUsername(): string {
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

export function normalizeHostname(value: string): string {
  const name = value.replace(/\.local\.?$/i, "").trim();
  return name || "Sqraft";
}

/** API 的 `platform` 枚举本期只认 macos / windows；其它平台按 macos 处理。 */
function platformName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "windows" : "macos";
}

async function readMacOsVersion(env: DeviceEnv): Promise<string> {
  try {
    const value = (await env.run("sw_vers", ["-productVersion"])).trim();
    if (value) return value;
  } catch {
    // 读不到就用内核版本兜底
  }
  return env.osRelease;
}

async function machineSource(env: DeviceEnv): Promise<string> {
  try {
    if (env.platform === "win32") {
      const output = await env.run("reg", [
        "query",
        "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
        "/v",
        "MachineGuid",
      ]);
      const match = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/.exec(output);
      if (match?.[1]) return match[1].toLowerCase();
    } else {
      const output = await env.run("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
      const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output);
      if (match?.[1]) return match[1].toLowerCase();
    }
  } catch {
    // 落到底下的退化标识
  }
  return `${env.hostname}\n${env.username}\n${env.platform}`;
}

/** 机器标识的 SHA-256（64 位小写十六进制）。 */
export async function readMachineKey(env: DeviceEnv): Promise<string> {
  const source = await machineSource(env);
  return createHash("sha256").update(source).digest("hex");
}

/** 首次登录 / 首次启动时生成完整设备身份。 */
export async function resolveDeviceIdentity(env: DeviceEnv): Promise<DeviceIdentity> {
  const platform = platformName(env.platform);
  const machineKey = await readMachineKey(env);
  return {
    machineKey,
    device: {
      id: env.randomUUID(),
      name: normalizeHostname(env.hostname),
      platform,
      osVersion: platform === "windows" ? env.osRelease : await readMacOsVersion(env),
      clientVersion: env.clientVersion,
    },
  };
}
