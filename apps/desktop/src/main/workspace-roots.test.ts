import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKnownWorkspaceRoot, rememberWorkspacePath, resetWorkspaceRootsForTests } from "./workspace-roots";

let base = "";
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sqraft-roots-"));
  await mkdir(join(base, "project"), { recursive: true });
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("主进程工作区根目录登记", () => {
  it("只放行打开或保存过的文档目录", async () => {
    resetWorkspaceRootsForTests();
    const dir = join(base, "project");
    expect(isKnownWorkspaceRoot(dir)).toBe(false);
    await rememberWorkspacePath(join(dir, "doc.sqraft"));
    expect(isKnownWorkspaceRoot(dir)).toBe(true);
    expect(isKnownWorkspaceRoot(join(dir, "sub"))).toBe(false);
    expect(isKnownWorkspaceRoot(base)).toBe(false);
  });
});
