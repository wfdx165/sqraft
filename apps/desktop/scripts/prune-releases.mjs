/**
 * 清理 GitHub 上过期的 release：最多保留最新 5 个非 draft 版本（含 pre-release）。
 *
 * 纯操作在 `pruneOldReleases()`（可注入 gh 便于单测），CLI 入口只在直接执行时运行：
 *   pnpm release:prune             # 立即清理（release、资产与 git tag 一起删）
 *   pnpm release:prune --dry-run   # 只列出保留 / 将删除的版本
 *
 * 发版脚本在 `publish:release` / `release --publish` 成功且 latest.json 生效后自动调用；
 * 清理失败只告警，不让已经上线的发版命令失败退出。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RELEASE_RETENTION_COUNT, selectReleasesToPrune } from "./release-utils.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(here, "..");

const LIST_JQ = ".[] | {tag_name, draft, prerelease, assets: (.assets | length)}";

function defaultGh(args, options = {}) {
  return spawnSync("gh", args, { encoding: "utf8", ...options });
}

function errorText(result) {
  return `${result.stderr ?? ""}${result.stdout ?? ""}`.trim() || `exit ${result.status}`;
}

/**
 * 列出非 draft release，选出超出保留窗口的版本并逐个删除（`--cleanup-tag` 连 git tag 一起删）。
 * 返回 `{ ok, error?, kept, deleted, failed, wouldDelete }`；不会抛异常。
 */
export function pruneOldReleases({
  repo,
  keep = RELEASE_RETENTION_COUNT,
  dryRun = false,
  cwd = process.cwd(),
  ghImpl = defaultGh,
  log = console.log,
  warn = console.warn,
}) {
  const listed = ghImpl(
    ["api", "--paginate", `repos/${repo}/releases?per_page=100`, "--jq", LIST_JQ],
    { cwd },
  );
  if (listed.status !== 0) {
    const error = `读取 release 列表失败：${errorText(listed)}`;
    warn(`release:prune: ${error}`);
    return { ok: false, error, kept: [], deleted: [], failed: [], wouldDelete: [] };
  }

  let releases;
  try {
    releases = (listed.stdout ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    const message = `无法解析 gh release 列表输出：${error instanceof Error ? error.message : String(error)}`;
    warn(`release:prune: ${message}`);
    return { ok: false, error: message, kept: [], deleted: [], failed: [], wouldDelete: [] };
  }

  const { kept, toDelete } = selectReleasesToPrune(releases, keep);
  const keptTags = kept.map((release) => release.tag_name);
  log(
    `release:prune: ${releases.length} 个 release，保留最新 ${keptTags.length}/${keep} 个` +
      (keptTags.length > 0 ? `：${keptTags.join(", ")}` : ""),
  );
  if (toDelete.length === 0) {
    log("release:prune: 没有需要清理的旧版本");
    return { ok: true, kept, deleted: [], failed: [], wouldDelete: [] };
  }

  const deleted = [];
  const failed = [];
  const wouldDelete = [];
  for (const release of toDelete) {
    const tagName = release.tag_name;
    const assetNote = typeof release.assets === "number" ? `（${release.assets} 个资产）` : "";
    if (dryRun) {
      wouldDelete.push(tagName);
      log(`release:prune: [dry-run] 将删除 ${tagName}${assetNote}（含 git tag）`);
      continue;
    }
    const result = ghImpl(
      ["release", "delete", tagName, "--repo", repo, "--yes", "--cleanup-tag"],
      { cwd },
    );
    if (result.status === 0) {
      deleted.push(tagName);
      log(`release:prune: 已删除 ${tagName}${assetNote}（含 git tag）`);
    } else {
      const error = errorText(result);
      failed.push({ tag: tagName, error });
      warn(`release:prune: 删除 ${tagName} 失败：${error}`);
    }
  }

  if (failed.length > 0) {
    warn(
      `release:prune: 有 ${failed.length} 个旧版本未删除；可稍后重跑 pnpm release:prune` +
        `（保留窗口 ${keep} 个不变）`,
    );
  }
  return { ok: failed.length === 0, kept, deleted, failed, wouldDelete };
}

function readRepo() {
  const config = JSON.parse(readFileSync(join(desktopRoot, "update.config.json"), "utf8"));
  const repo = config.repo;
  if (typeof repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`update.config.json 的 repo 不合法：${String(repo)}`);
  }
  return repo;
}

const HELP = `用法：
  pnpm release:prune             清理旧版本（release、资产与 git tag 一起删），最多保留最新 ${RELEASE_RETENTION_COUNT} 个
  pnpm release:prune --dry-run   只列出保留与将删除的版本，不执行删除

计数口径：非 draft 的 GitHub release（含 pre-release）按版本号降序；draft 与异常 tag 不计数也不删除。`;

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const known = new Set(["--dry-run"]);
  const unknown = argv.filter((arg) => !known.has(arg));
  if (unknown.length > 0) {
    console.error(`release:prune: 未知参数：${unknown.join(" ")}`);
    console.error(HELP);
    return 1;
  }
  let repo;
  try {
    repo = readRepo();
  } catch (error) {
    console.error(`release:prune: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const dryRun = argv.includes("--dry-run");
  const result = pruneOldReleases({ repo, dryRun, cwd: resolve(desktopRoot, "../..") });
  return result.ok ? 0 : 1;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  process.exit(main(process.argv.slice(2)));
}
