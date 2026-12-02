/**
 * 只读探测系统代理，**仅用于界面展示**（ADR-0050）。
 *
 * Chromium 不暴露"我现在实际在用什么代理"，所以"跟随系统"档下界面默认是瞎的：
 * 系统设了没设、是不是 PAC、是不是自动检测，只能自己去读。
 *
 * 探测结果不参与任何请求决策——决策永远交给 Chromium；
 * 这里读错了最多显示错一行字，不会把流量导到别处。
 */
import { execFile } from "node:child_process";
import type { SystemProxyInfo } from "../../shared/ipc";
import { logApp } from "../mcp/log";
import { checkProxyUrl, proxyAddressText } from "./config";

export const UNKNOWN_SYSTEM_PROXY: SystemProxyInfo = { status: "unknown", url: null, pacUrl: null };

function flagOf(values: Map<string, string>, key: string): boolean {
  return values.get(key) === "1";
}

function numberText(value: string | undefined): number {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** `scutil --proxy` 的输出（macOS）。 */
export function parseScutilProxy(text: string): SystemProxyInfo {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim());
  }

  const pacUrl = values.get("ProxyAutoConfigURLString") ?? "";
  if (flagOf(values, "ProxyAutoConfigEnable") && pacUrl) return { status: "pac", url: null, pacUrl };

  const picks: Array<[string, string, string, "http" | "socks5"]> = [
    ["HTTPSEnable", "HTTPSProxy", "HTTPSPort", "http"],
    ["HTTPEnable", "HTTPProxy", "HTTPPort", "http"],
    ["SOCKSEnable", "SOCKSProxy", "SOCKSPort", "socks5"],
  ];
  for (const [enableKey, hostKey, portKey, scheme] of picks) {
    if (!flagOf(values, enableKey)) continue;
    const host = values.get(hostKey) ?? "";
    const port = numberText(values.get(portKey));
    if (!host || !port) continue;
    const address = checkProxyUrl(`${scheme}://${host}:${port}`);
    if (address.ok) return { status: "set", url: proxyAddressText(address.address), pacUrl: null };
  }

  if (flagOf(values, "ProxyAutoDiscoveryEnable")) return { status: "auto", url: null, pacUrl: null };
  return { status: "none", url: null, pacUrl: null };
}

/** Windows 的 `ProxyServer` 可能是 `127.0.0.1:7890`，也可能是 `http=…;https=…`。 */
function windowsProxyUrl(server: string): string | null {
  const text = server.trim();
  if (!text) return null;
  let pick = text;
  if (text.includes("=")) {
    const parts = new Map<string, string>();
    for (const part of text.split(";")) {
      const [key, value] = part.split("=");
      if (key && value) parts.set(key.trim().toLowerCase(), value.trim());
    }
    pick = parts.get("https") ?? parts.get("http") ?? [...parts.values()][0] ?? "";
  }
  if (!pick) return null;
  const address = checkProxyUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(pick) ? pick : `http://${pick}`);
  return address.ok ? proxyAddressText(address.address) : null;
}

/** `reg query …\Internet Settings` 的输出（Windows，WinINET）。 */
export function parseRegQuery(text: string): SystemProxyInfo {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+(\S+)\s+REG_\w+\s+(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim());
  }

  const autoConfig = values.get("AutoConfigURL") ?? "";
  if (autoConfig) return { status: "pac", url: null, pacUrl: autoConfig };

  const server = values.get("ProxyServer") ?? "";
  if (/^(0x)?1$/i.test(values.get("ProxyEnable") ?? "") && server) {
    const url = windowsProxyUrl(server);
    return url ? { status: "set", url, pacUrl: null } : { ...UNKNOWN_SYSTEM_PROXY };
  }

  if (/^(0x)?1$/i.test(values.get("AutoDetect") ?? "")) return { status: "auto", url: null, pacUrl: null };
  return { status: "none", url: null, pacUrl: null };
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: 1_500, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(String(stdout));
      },
    );
  });
}

/** 读一次系统代理；失败一律 `unknown`，不抛错、不影响启动。 */
export async function probeSystemProxy(platform: NodeJS.Platform = process.platform): Promise<SystemProxyInfo> {
  try {
    if (platform === "darwin") return parseScutilProxy(await run("scutil", ["--proxy"]));
    if (platform === "win32") {
      return parseRegQuery(
        await run("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"]),
      );
    }
    return { ...UNKNOWN_SYSTEM_PROXY };
  } catch (error) {
    logApp("warn", "proxy: system probe failed", {
      platform,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ...UNKNOWN_SYSTEM_PROXY };
  }
}
