import { describe, expect, it } from "vitest";
import { pruneOldReleases } from "./prune-releases.mjs";

const REPO = "wfdx165/sqraft";

function release(tag_name, extra = {}) {
  return { tag_name, draft: false, prerelease: false, assets: 6, ...extra };
}

function fakeGh(releases, deleteFailures = new Set()) {
  const calls = [];
  const ghImpl = (args) => {
    calls.push(args);
    if (args[0] === "api") {
      return {
        status: 0,
        stdout: `${releases.map((item) => JSON.stringify(item)).join("\n")}\n`,
        stderr: "",
      };
    }
    if (args[0] === "release" && args[1] === "delete") {
      if (deleteFailures.has(args[2])) return { status: 1, stdout: "", stderr: "delete failed" };
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return { calls, ghImpl };
}

const releases = [
  release("v0.1.6"),
  release("v0.1.5"),
  release("v0.1.4"),
  release("v0.1.3"),
  release("v0.1.2"),
  release("v0.1.1"),
  release("v0.1.0"),
  release("v0.0.2"),
];

describe("release:prune 旧版本清理", () => {
  it("保留最新 5 个，删除更早的 release 并一起删 git tag", () => {
    const { calls, ghImpl } = fakeGh(releases);
    const result = pruneOldReleases({
      repo: REPO,
      ghImpl,
      log: () => {},
      warn: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.kept.map((item) => item.tag_name)).toEqual([
      "v0.1.6",
      "v0.1.5",
      "v0.1.4",
      "v0.1.3",
      "v0.1.2",
    ]);
    expect(result.deleted).toEqual(["v0.1.1", "v0.1.0", "v0.0.2"]);
    expect(result.failed).toEqual([]);

    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      `repos/${REPO}/releases?per_page=100`,
      "--jq",
      ".[] | {tag_name, draft, prerelease, assets: (.assets | length)}",
    ]);
    expect(calls.slice(1)).toEqual([
      ["release", "delete", "v0.1.1", "--repo", REPO, "--yes", "--cleanup-tag"],
      ["release", "delete", "v0.1.0", "--repo", REPO, "--yes", "--cleanup-tag"],
      ["release", "delete", "v0.0.2", "--repo", REPO, "--yes", "--cleanup-tag"],
    ]);
  });

  it("--dry-run 只列清单，不执行删除", () => {
    const { calls, ghImpl } = fakeGh(releases);
    const logs = [];
    const result = pruneOldReleases({
      repo: REPO,
      dryRun: true,
      ghImpl,
      log: (line) => logs.push(line),
      warn: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.deleted).toEqual([]);
    expect(result.wouldDelete).toEqual(["v0.1.1", "v0.1.0", "v0.0.2"]);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("api");
    expect(logs.some((line) => line.includes("[dry-run] 将删除 v0.1.1"))).toBe(true);
  });

  it("删除某个版本失败时继续删其余版本并回报失败清单", () => {
    const { calls, ghImpl } = fakeGh(releases, new Set(["v0.1.0"]));
    const result = pruneOldReleases({
      repo: REPO,
      ghImpl,
      log: () => {},
      warn: () => {},
    });
    expect(result.ok).toBe(false);
    expect(result.deleted).toEqual(["v0.1.1", "v0.0.2"]);
    expect(result.failed).toEqual([{ tag: "v0.1.0", error: "delete failed" }]);
    // 失败后仍继续处理后续版本
    expect(calls.filter((args) => args[1] === "delete")).toHaveLength(3);
  });

  it("读取 release 列表失败时返回错误、不执行删除", () => {
    const calls = [];
    const result = pruneOldReleases({
      repo: REPO,
      ghImpl: (args) => {
        calls.push(args);
        return { status: 1, stdout: "", stderr: "gh not logged in" };
      },
      log: () => {},
      warn: () => {},
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("gh not logged in");
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("api");
  });

  it("没有超出窗口的版本时不调用删除", () => {
    const { calls, ghImpl } = fakeGh(releases.slice(0, 5));
    const result = pruneOldReleases({
      repo: REPO,
      ghImpl,
      log: () => {},
      warn: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.deleted).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
