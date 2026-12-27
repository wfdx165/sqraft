import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildInstallScript,
  buildWindowsInstallScript,
  parseFailedVersion,
  resolveInstallSupport,
  updateArtifactPath,
  windowsInstallPathsOf,
  type ScriptOptions,
} from "./install";

const writable = async () => true;

function scriptOptions(patch: Partial<ScriptOptions> = {}): ScriptOptions {
  return {
    appPath: "/Applications/Sqraft.app",
    backupPath: "/Applications/Sqraft.app.backup",
    zipPath: "/tmp/update.zip",
    scriptPath: "/tmp/install.sh",
    logPath: "/tmp/install.log",
    markerPath: "/tmp/launched",
    failedPath: "/tmp/install-failed.json",
    stagingPath: "/tmp/staging",
    pid: 123,
    version: "0.1.3",
    appName: "Sqraft.app",
    ...patch,
  };
}

describe("更新支持判定", () => {
  it("开发态一律不检查", async () => {
    const support = await resolveInstallSupport({
      packaged: false,
      platform: "darwin",
      arch: "arm64",
      executable: "/Applications/Sqraft.app/Contents/MacOS/Sqraft",
    });
    expect(support.mode).toBe("none");
  });

  it("打包后的 Windows 目录可写 → 静默安装", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "win32",
      arch: "x64",
      executable: "C:\\Users\\me\\AppData\\Local\\Programs\\Sqraft\\Sqraft.exe",
      isWritable: writable,
    });
    expect(support.mode).toBe("install");
    expect(support.appPath).toBe("C:\\Users\\me\\AppData\\Local\\Programs\\Sqraft");
  });

  it("Windows 安装目录不可写（所有用户安装）→ 只提示", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "win32",
      arch: "x64",
      executable: "C:\\Program Files\\Sqraft\\Sqraft.exe",
      isWritable: async () => false,
    });
    expect(support.mode).toBe("notify");
    expect(support.reason).not.toBe("");
    expect(support.appPath).toBe("C:\\Program Files\\Sqraft");
  });

  it("macOS arm64 且可写 → 就地安装", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      executable: "/Applications/Sqraft.app/Contents/MacOS/Sqraft",
      isWritable: writable,
    });
    expect(support.mode).toBe("install");
    expect(support.appPath).toBe("/Applications/Sqraft.app");
  });

  it("macOS x64 且可写 → 同样就地安装（ADR-0046）", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "darwin",
      arch: "x64",
      executable: "/Applications/Sqraft.app/Contents/MacOS/Sqraft",
      isWritable: writable,
    });
    expect(support.mode).toBe("install");
    expect(support.appPath).toBe("/Applications/Sqraft.app");
  });

  it("macOS 其它架构（如 ia32）不检查", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "darwin",
      arch: "ia32",
      executable: "/Applications/Sqraft.app/Contents/MacOS/Sqraft",
      isWritable: writable,
    });
    expect(support.mode).toBe("none");
  });

  it("Linux 等平台不检查", async () => {
    const support = await resolveInstallSupport({
      packaged: true,
      platform: "linux",
      arch: "x64",
      executable: "/opt/sqraft/sqraft",
      isWritable: writable,
    });
    expect(support.mode).toBe("none");
  });
});

describe("安装脚本", () => {
  it("替换前用 lipo 校验架构，期望值来自当前进程", () => {
    const script = buildInstallScript(scriptOptions({ expectedArch: "x64" }));
    expect(script).toContain("EXPECTED_ARCH='x64'");
    expect(script).toContain("/usr/bin/lipo -archs");
    // 校验必须发生在移走旧版本之前
    expect(script.indexOf("lipo -archs")).toBeLessThan(script.indexOf('mv "$APP" "$BACKUP"'));
  });

  it("arm64 期望值同样写进脚本", () => {
    const script = buildInstallScript(scriptOptions({ expectedArch: "arm64" }));
    expect(script).toContain("EXPECTED_ARCH='arm64'");
    expect(script).toContain('*" arm64 "*) GOT_ARCH=arm64');
  });

  it.skipIf(process.platform === "win32")("生成的脚本通过 /bin/sh 语法检查", () => {
    const script = buildInstallScript(scriptOptions({ expectedArch: "x64" }));
    const result = spawnSync("/bin/sh", ["-n"], { input: script, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe("Windows 安装脚本与回执", () => {
  it.skipIf(process.platform !== "win32")("生成的安装助手通过 PowerShell 语法解析", () => {
    const paths = windowsInstallPathsOf("C:\\Users\\me\\AppData\\Roaming\\Sqraft", "0.2.0");
    const script = buildWindowsInstallScript({
      ...paths,
      pid: 42,
      version: "0.2.0",
      installDir: "C:\\Users\\me\\AppData\\Local\\Programs\\Sqraft",
      appExe: "C:\\Users\\me\\AppData\\Local\\Programs\\Sqraft\\Sqraft.exe",
    });
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const command = [
      `$source = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}'))`,
      "$tokens = $null; $errors = $null",
      "[System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors) | Out-Null",
      "if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }",
    ].join("; ");
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it("失败回执记录版本与安装错误", () => {
    const paths = windowsInstallPathsOf("/tmp/userData", "0.2.0");
    const script = buildWindowsInstallScript({
      ...paths,
      pid: 42,
      version: "0.2.0",
      installDir: "C:\\Program Files\\Sqraft",
      appExe: "C:\\Program Files\\Sqraft\\Sqraft.exe",
    });
    expect(script).toContain(
      "Set-Content -LiteralPath $failed -Value (@{ version = $version; error = $detail } | ConvertTo-Json -Compress) -Encoding UTF8",
    );
    // Visible installer (no /S); /D= remains the final NSIS argument.
    expect(script).toContain('Start-Process -FilePath $installer -ArgumentList "/D=$installDir" -PassThru -Wait');
    expect(script).not.toContain('"/S');
    expect(script).toContain('Write-InstallLog "helper started version=$version pid=$appPid"');
    expect(script).toContain('Write-InstallLog "installer exited code=$($p.ExitCode)"');
    expect(script).toContain('Write-InstallLog "failed version=$version error=$detail"');
    expect(script).toContain('Write-InstallLog "relaunch requested path=$appExe"');
  });

  it("parseFailedVersion 兼容纯文本与旧 JSON 回执", () => {
    expect(parseFailedVersion("0.2.0\n")).toBe("0.2.0");
    expect(parseFailedVersion('{"version":"0.2.0","error":"installer exit 1"}')).toBe("0.2.0");
    expect(parseFailedVersion("  ")).toBeNull();
    expect(parseFailedVersion('{"error":"no version"}')).toBe('{"error":"no version"}');
  });

  it("跨平台清理路径：Windows 按版本定位安装器，其它回退 update.zip", () => {
    expect(updateArtifactPath("win32", "C:\\data", "0.2.0")).toMatch(/updates[\\/]Sqraft-0\.2\.0-windows-x64-setup\.exe$/);
    expect(updateArtifactPath("win32", "C:\\data", null)).toMatch(/updates[\\/]update\.zip$/);
    expect(updateArtifactPath("darwin", "/data", "0.2.0")).toMatch(/[/\\]data[/\\]updates[/\\]update\.zip$/);
  });
});
