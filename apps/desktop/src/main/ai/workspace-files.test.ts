import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorkspaceTextFiles,
  prepareWorkspaceRoot,
  readWorkspaceTextFile,
  resolveWorkspaceRelative,
  writeWorkspaceDesignFile,
} from "./workspace-files";
import { MAX_AI_FILE_BYTES } from "../../shared/ai-files";

let base = "";
let root = "";
let outside = "";

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sqraft-workspace-"));
  root = join(base, "project");
  outside = join(base, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "prd.md"), "line1\nline2\nline3\n");
  await writeFile(
    join(root, "long.md"),
    Array.from({ length: 2500 }, (_, index) => `line ${index + 1}`).join("\n"),
  );
  await writeFile(join(root, "design.md"), "# Spec\n");
  await writeFile(join(root, "notes.txt"), "hello");
  await writeFile(join(root, "image.png"), "not really text");
  await writeFile(join(root, "binary.txt"), Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(join(root, "invalid.txt"), Buffer.from([0xff, 0xfe, 0xfd]));
  await writeFile(join(root, "big.md"), "a".repeat(MAX_AI_FILE_BYTES + 1));
  await writeFile(join(outside, "secret.md"), "secret");
  await symlink(join(outside, "secret.md"), join(root, "escape.md"));
  await symlink(join(root, "notes.txt"), join(root, "alias.txt"));
  await mkdir(join(root, "node_modules"), { recursive: true });
  await writeFile(join(root, "node_modules", "skip.md"), "skip");
  await mkdir(join(root, ".hidden"), { recursive: true });
  await writeFile(join(root, ".hidden", "skip.md"), "skip");
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "sub", "nested.md"), "nested");
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("工作区文件访问", () => {
  it("只接受工作区相对路径，拒绝绝对路径与目录穿越", () => {
    const real = join(root, "prd.md");
    expect(resolveWorkspaceRelative(root, "prd.md")).toBe(real);
    expect(resolveWorkspaceRelative(root, "./sub/../prd.md")).toBe(real);
    expect(resolveWorkspaceRelative(root, "../outside/secret.md")).toBeNull();
    expect(resolveWorkspaceRelative(root, "sub/../../outside/secret.md")).toBeNull();
    expect(resolveWorkspaceRelative(root, "..\\outside\\secret.md")).toBeNull();
    expect(resolveWorkspaceRelative(root, join(root, "prd.md"))).toBeNull();
    expect(resolveWorkspaceRelative(root, "/etc/passwd")).toBeNull();
    expect(resolveWorkspaceRelative(root, "C:/Windows/win.ini")).toBeNull();
    expect(resolveWorkspaceRelative(root, "a\0b")).toBeNull();
    expect(resolveWorkspaceRelative(root, "")).toBeNull();
  });

  it("读取文本文件并支持行范围", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    expect(realRoot).not.toBeNull();
    const all = await readWorkspaceTextFile(realRoot!, "prd.md");
    expect(all).toMatchObject({ ok: true, path: "prd.md", startLine: 1, endLine: 4, totalLines: 4, truncated: false });
    expect(all.content).toBe("line1\nline2\nline3\n");
    const part = await readWorkspaceTextFile(realRoot!, "prd.md", { startLine: 2, endLine: 3 });
    expect(part).toMatchObject({ ok: true, startLine: 2, endLine: 3, totalLines: 4, truncated: true });
    expect(part.content).toBe("line2\nline3");
    expect(part.bytes).toBe(18);
  });

  it("full 模式读取完整文件，普通 read_file 仍保持 500/2000 行分段限制", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const full = await readWorkspaceTextFile(realRoot!, "long.md", { full: true });
    expect(full.ok).toBe(true);
    expect(full.totalLines).toBe(2500);
    expect(full.startLine).toBe(1);
    expect(full.endLine).toBe(2500);
    expect(full.truncated).toBe(false);
    expect(full.content?.endsWith("line 2500")).toBe(true);
    const paged = await readWorkspaceTextFile(realRoot!, "long.md", { startLine: 1, endLine: 3000 });
    expect(paged.ok).toBe(true);
    expect(paged.endLine).toBe(2000);
    expect(paged.truncated).toBe(true);
  });

  it("拒绝不支持的类型、二进制、非 UTF-8 与超限文件", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    expect((await readWorkspaceTextFile(realRoot!, "image.png")).ok).toBe(false);
    expect((await readWorkspaceTextFile(realRoot!, "binary.txt")).error).toContain("二进制");
    expect((await readWorkspaceTextFile(realRoot!, "invalid.txt")).error).toContain("UTF-8");
    expect((await readWorkspaceTextFile(realRoot!, "big.md")).error).toContain("1MB");
    expect((await readWorkspaceTextFile(realRoot!, "missing.md")).error).toContain("不存在");
    expect((await readWorkspaceTextFile(realRoot!, "sub")).ok).toBe(false);
  });

  it("符号链接解析后仍必须在工作区内", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const escaped = await readWorkspaceTextFile(realRoot!, "escape.md");
    expect(escaped.ok).toBe(false);
    expect(escaped.error).toContain("工作区");
    const alias = await readWorkspaceTextFile(realRoot!, "alias.txt");
    expect(alias).toMatchObject({ ok: true, path: "notes.txt", content: "hello" });
  });

  it("list_files 忽略隐藏目录、node_modules、非文本与符号链接", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const listed = await listWorkspaceTextFiles(realRoot!);
    expect(listed.ok).toBe(true);
    expect(listed.files).toContain("design.md");
    expect(listed.files).toContain("prd.md");
    expect(listed.files).toContain("sub/nested.md");
    expect(listed.files).not.toContain("node_modules/skip.md");
    expect(listed.files).not.toContain(".hidden/skip.md");
    expect(listed.files).not.toContain("image.png");
    expect(listed.files).not.toContain("escape.md");
    expect(listed.files).not.toContain("alias.txt");
  });

  it("write_file 只写根目录 design.md，原子写并返回字节数", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const result = await writeWorkspaceDesignFile(realRoot!, "# Updated\n\n- token\n");
    expect(result.ok).toBe(true);
    expect(result.path).toBe("design.md");
    expect(result.bytes).toBeGreaterThan(0);
    const read = await readWorkspaceTextFile(realRoot!, "design.md");
    expect(read.content).toBe("# Updated\n\n- token\n");
    expect((await writeWorkspaceDesignFile(realRoot!, "x".repeat(MAX_AI_FILE_BYTES + 1))).ok).toBe(false);
    expect((await writeWorkspaceDesignFile(realRoot!, 123)).ok).toBe(false);
  });

  it("write_file 拒绝被符号链接替换成工作区外的 design.md", async () => {
    const escapedRoot = join(base, "escaped");
    await mkdir(escapedRoot, { recursive: true });
    await symlink(join(outside, "secret.md"), join(escapedRoot, "design.md"));
    const realRoot = await prepareWorkspaceRoot(escapedRoot);
    const result = await writeWorkspaceDesignFile(realRoot!, "should not overwrite");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("工作区");
  });

  it("根目录必须是真实存在的目录", async () => {
    expect(await prepareWorkspaceRoot(join(root, "prd.md"))).toBeNull();
    expect(await prepareWorkspaceRoot(join(base, "nope"))).toBeNull();
    expect(await prepareWorkspaceRoot("relative/path")).toBeNull();
    expect(await prepareWorkspaceRoot(null)).toBeNull();
  });
});
