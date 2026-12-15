import { describe, expect, it } from "vitest";
import { appBundlePathOf, buildInstallScript, installPathsOf, signingTeamOf, type ScriptOptions } from "./install";
import { compareVersions, isTrustedUpdateUrl, parseApiLatest, parseLatest, UpdateManifestError } from "./protocol";

const sha = "a".repeat(64);
const asset = (overrides: Record<string, unknown> = {}) => ({
  url: "https://github.com/wfdx165/sqraft/releases/download/v0.1.0/Sqraft-0.1.0-arm64.zip",
  sha256: sha,
  ...overrides,
});

function errorKey(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(UpdateManifestError);
    return (error as UpdateManifestError).key;
  }
  throw new Error("expected parseLatest to throw");
}

describe("版本比较", () => {
  it("按段比较，不被字符串顺序骗", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBe(-1);
    expect(compareVersions("v0.2.0", "0.1.9")).toBe(1);
  });

  it("同号正式版高于预发布版", () => {
    expect(compareVersions("0.1.0", "0.1.0-beta.1")).toBe(1);
    expect(compareVersions("0.1.0-beta.1", "0.1.0-beta.2")).toBe(-1);
  });

  it("脏数据当 0 处理，不抛错", () => {
    expect(compareVersions("", "0.0.1")).toBe(-1);
    expect(compareVersions("abc", "0.0.0")).toBe(0);
  });
});

describe("下载地址校验", () => {
  it("默认只放行 HTTPS，不接受任何 http", () => {
    expect(isTrustedUpdateUrl("https://dl.sqraft.com/x.zip")).toBe(true);
    expect(isTrustedUpdateUrl("https://evil.example.com/x.zip")).toBe(true);
    expect(isTrustedUpdateUrl("http://github.com/a/b")).toBe(false);
    expect(isTrustedUpdateUrl("http://127.0.0.1:8080/x.zip")).toBe(false);
    expect(isTrustedUpdateUrl("http://localhost:8080/x.zip")).toBe(false);
  });

  it("显式开启 allowLocalHttp 时才放行本机 HTTP（仅 dev / 测试）", () => {
    const options = { allowLocalHttp: true };
    expect(isTrustedUpdateUrl("http://127.0.0.1:8080/x.zip", options)).toBe(true);
    expect(isTrustedUpdateUrl("http://localhost:8080/x.zip", options)).toBe(true);
    expect(isTrustedUpdateUrl("http://evil.example.com/x.zip", options)).toBe(false);
  });
});

describe("latest.json 校验", () => {
  it("接受合法清单", () => {
    const manifest = parseLatest({
      version: "0.1.0",
      publishedAt: "2026-11-03T00:00:00Z",
      notes: "第一版",
      assets: { "mac-arm64": asset(), "mac-arm64-dmg": asset({ url: "https://github.com/a/b/x.dmg" }) },
    });
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.assets["mac-arm64"].sha256).toBe(sha);
  });

  it("版本号不合法直接拒绝", () => {
    expect(errorKey(() => parseLatest({ version: "latest", assets: { "mac-arm64": asset() } }))).toBe(
      "update.manifestVersion",
    );
  });

  it("只有 mac-x64 资产也接受（Intel 包）", () => {
    const manifest = parseLatest({ version: "0.1.0", assets: { "mac-x64": asset() } });
    expect(manifest.assets["mac-x64"].sha256).toBe(sha);
  });

  it("minOS 可选；写了必须是合法 macOS 版本", () => {
    const withMin = parseLatest({ version: "0.1.0", minOS: "12.0", assets: { "mac-arm64": asset() } });
    expect(withMin.minOS).toBe("12.0");

    const withoutMin = parseLatest({ version: "0.1.0", assets: { "mac-arm64": asset() } });
    expect(withoutMin.minOS).toBeNull();

    const explicitNull = parseLatest({ version: "0.1.0", minOS: null, assets: { "mac-arm64": asset() } });
    expect(explicitNull.minOS).toBeNull();

    expect(
      errorKey(() => parseLatest({ version: "0.1.0", minOS: "12.x", assets: { "mac-arm64": asset() } })),
    ).toBe("update.manifestMinOS");
    expect(
      errorKey(() => parseLatest({ version: "0.1.0", minOS: "", assets: { "mac-arm64": asset() } })),
    ).toBe("update.manifestMinOS");
    expect(
      errorKey(() => parseLatest({ version: "0.1.0", minOS: 12, assets: { "mac-arm64": asset() } })),
    ).toBe("update.manifestMinOS");
  });

  it("缺 macOS 资产或 sha256 不对都拒绝", () => {
    expect(errorKey(() => parseLatest({ version: "0.1.0", assets: {} }))).toBe("update.manifestAsset");
    expect(
      errorKey(() => parseLatest({ version: "0.1.0", assets: { "mac-arm64": asset({ sha256: "zz" }) } })),
    ).toBe("update.manifestAsset");
  });

  it("非 HTTPS 的资产不算数", () => {
    expect(
      errorKey(() =>
        parseLatest({ version: "0.1.0", assets: { "mac-arm64": asset({ url: "http://evil.example.com/a.zip" }) } }),
      ),
    ).toBe("update.manifestAsset");
  });

  it("只有 win-x64 资产也接受", () => {
    const manifest = parseLatest({ version: "0.1.0", assets: { "win-x64": asset() } });
    expect(manifest.assets["win-x64"].sha256).toBe(sha);
  });

  it("非对象清单给出明确错误码", () => {
    expect(errorKey(() => parseLatest(null))).toBe("update.manifestNotObject");
  });
});

describe("API 清单适配", () => {
  it("Unix 秒转 ISO，notes / min_os 可为 null", () => {
    const manifest = parseApiLatest({
      version: "0.1.0",
      published_at: 1_800_000_000,
      notes: null,
      min_os: null,
      assets: { "mac-arm64": asset() },
    });
    expect(manifest?.version).toBe("0.1.0");
    expect(manifest?.publishedAt).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(manifest?.notes).toBeNull();
    expect(manifest?.minOS).toBeNull();
  });

  it("data = null 表示没有清单", () => {
    expect(parseApiLatest(null)).toBeNull();
  });

  it("非法 / 超范围的 published_at 退化为 null，不抛 RangeError", () => {
    const manifest = parseApiLatest({
      version: "0.1.0",
      published_at: 1e20,
      notes: null,
      min_os: null,
      assets: { "mac-arm64": asset() },
    });
    expect(manifest?.publishedAt).toBeNull();
  });

  it("本机 HTTP 资产默认被拒，允许 allowLocalHttp 时接受", () => {
    const raw = {
      version: "0.1.0",
      published_at: 1_800_000_000,
      notes: null,
      min_os: null,
      assets: { "mac-arm64": asset({ url: "http://127.0.0.1:8080/Sqraft.zip" }) },
    };
    expect(() => parseApiLatest(raw)).toThrow(UpdateManifestError);
    expect(parseApiLatest(raw, { allowLocalHttp: true })?.assets["mac-arm64"]?.url).toBe(
      "http://127.0.0.1:8080/Sqraft.zip",
    );
  });
});

describe("安装路径与脚本", () => {
  it("从可执行文件反推 .app（只认 Contents/MacOS 结构）", () => {
    expect(appBundlePathOf("/Applications/Sqraft.app/Contents/MacOS/Sqraft")).toBe("/Applications/Sqraft.app");
    expect(appBundlePathOf("/usr/local/bin/sqraft")).toBeNull();
  });

  it("脚本包含等待、备份、回滚与启动标记判定", () => {
    const paths = installPathsOf("/Applications/Sqraft.app", "/Users/me/Library/Application Support/Sqraft");
    const options: ScriptOptions = {
      ...paths,
      pid: 1234,
      version: "0.1.0",
      appName: "Sqraft.app",
    };
    const script = buildInstallScript(options);
    expect(script).toContain("PID=1234");
    expect(script).toContain("/Applications/Sqraft.app.backup");
    expect(script).toContain("ditto -x -k");
    expect(script).toContain("启动超时，回滚");
    expect(script).toContain("Application Support");
  });

  it("含引号的路径不会破坏脚本", () => {
    const paths = installPathsOf("/Volumes/My Disk/Sqraft's.app", "/tmp/upd");
    const script = buildInstallScript({ ...paths, pid: 1, version: "0.1.0", appName: "Sqraft.app" });
    expect(script).toContain(`APP='/Volumes/My Disk/Sqraft'\\''s.app'`);
  });

  it("有 expectedTeam 时在挪走旧包之前验签与 Team", () => {
    const paths = installPathsOf("/Applications/Sqraft.app", "/tmp/upd");
    const script = buildInstallScript({
      ...paths,
      pid: 1,
      version: "0.0.5",
      appName: "Sqraft.app",
      expectedTeam: "5BJLY53QWY",
    });
    expect(script).toContain("EXPECTED_TEAM='5BJLY53QWY'");
    expect(script).toContain("/usr/bin/codesign --verify --deep --strict");
    expect(script).toContain("与当前 $EXPECTED_TEAM 不一致");
    // 校验必须发生在 `rm -rf "$BACKUP"` 之前：验签失败时旧包要还在原地
    expect(script.indexOf("codesign --verify")).toBeLessThan(script.indexOf('rm -rf "$BACKUP"'));
  });

  it("旧版本未签名（expectedTeam 为空）时跳过验签，替换链路不变", () => {
    const paths = installPathsOf("/Applications/Sqraft.app", "/tmp/upd");
    const script = buildInstallScript({ ...paths, pid: 1, version: "0.0.5", appName: "Sqraft.app" });
    expect(script).toContain("EXPECTED_TEAM=''");
    expect(script).toContain('if [ -n "$EXPECTED_TEAM" ]; then');
    expect(script).toContain('mv "$STAGING/$APPNAME" "$APP"');
  });

  it("读不到签名时 signingTeamOf 返回空串（未签名版本 / 路径不存在）", () => {
    expect(signingTeamOf("/nonexistent/Sqraft.app")).toBe("");
  });
});
