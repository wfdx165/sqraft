import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorkspaceAttachmentFiles,
  listWorkspaceTextFiles,
  prepareWorkspaceRoot,
  readWorkspaceAttachmentRaw,
  readWorkspaceTextFile,
  resolveWorkspaceRelative,
  writeWorkspaceDesignFile,
} from "./workspace-files";
import { AI_MENTION_MAX_FILES, MAX_AI_FILE_BYTES } from "../../shared/ai-files";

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
  await writeFile(join(root, "old.doc"), "legacy");
  await writeFile(join(root, "archive.zip"), "zip");
  await writeFile(join(root, "doc.sqraft"), "sqraft");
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

describe("工作区 @ 附件列表与读取", () => {
  it("列出图片 / 文本 / 文档，按相对路径全局排序，跳过隐藏项、忽略目录、符号链接与非附件类型", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const listed = await listWorkspaceAttachmentFiles(realRoot!);
    expect(listed.ok).toBe(true);
    const paths = listed.files.map((file) => file.path);
    expect(paths).toEqual([
      "big.md",
      "binary.txt",
      "design.md",
      "image.png",
      "invalid.txt",
      "long.md",
      "notes.txt",
      "prd.md",
      "sub/nested.md",
    ]);
    expect(paths).not.toContain("node_modules/skip.md");
    expect(paths).not.toContain(".hidden/skip.md");
    expect(paths).not.toContain("escape.md");
    expect(paths).not.toContain("alias.txt");
    expect(paths).not.toContain("old.doc");
    expect(paths).not.toContain("archive.zip");
    expect(paths).not.toContain("doc.sqraft");
    expect(listed.truncated).toBe(false);
    const byPath = new Map(listed.files.map((file) => [file.path, file]));
    expect(byPath.get("image.png")).toMatchObject({ kind: "image", size: 15 });
    expect(byPath.get("prd.md")).toMatchObject({ kind: "text" });
    expect(byPath.get("sub/nested.md")).toMatchObject({ kind: "text" });
  });

  it("递归到第 6 层（@ 列表），list_files 仍保持 4 层", async () => {
    const deepRoot = await mkdtemp(join(tmpdir(), "sqraft-workspace-deep-"));
    try {
      const deep = (levels: number) =>
        join(deepRoot, ...Array.from({ length: levels }, (_, index) => `d${index + 1}`));
      await mkdir(deep(7), { recursive: true });
      await writeFile(join(deepRoot, "root.md"), "0");
      await writeFile(join(deep(4), "four.md"), "4");
      await writeFile(join(deep(6), "six.md"), "6");
      await writeFile(join(deep(7), "seven.md"), "7");
      const listed = await listWorkspaceAttachmentFiles(deepRoot);
      const paths = listed.files.map((file) => file.path);
      expect(paths).toContain("root.md");
      expect(paths).toContain("d1/d2/d3/d4/four.md");
      expect(paths).toContain("d1/d2/d3/d4/d5/d6/six.md");
      expect(paths).not.toContain("d1/d2/d3/d4/d5/d6/d7/seven.md");
      const textOnly = await listWorkspaceTextFiles(deepRoot);
      expect(textOnly.files).toContain("d1/d2/d3/d4/four.md");
      expect(textOnly.files).not.toContain("d1/d2/d3/d4/d5/d6/six.md");
    } finally {
      await rm(deepRoot, { recursive: true, force: true });
    }
  });

  it("先收集后全局按相对路径排序并截取前 500 个，超出时标记 truncated", async () => {
    const manyRoot = await mkdtemp(join(tmpdir(), "sqraft-workspace-many-"));
    try {
      await mkdir(join(manyRoot, "a"), { recursive: true });
      await writeFile(join(manyRoot, "a.md"), "a");
      await writeFile(join(manyRoot, "a", "x.md"), "x");
      await writeFile(join(manyRoot, "b.md"), "b");
      const small = await listWorkspaceAttachmentFiles(manyRoot);
      expect(small.files.map((file) => file.path)).toEqual(["a.md", "a/x.md", "b.md"]);
      expect(small.truncated).toBe(false);

      await Promise.all(
        Array.from({ length: 510 }, (_, index) =>
          writeFile(join(manyRoot, `f${String(index).padStart(3, "0")}.md`), "x"),
        ),
      );
      const capped = await listWorkspaceAttachmentFiles(manyRoot);
      expect(capped.files).toHaveLength(AI_MENTION_MAX_FILES);
      expect(capped.truncated).toBe(true);
      expect(capped.files.slice(0, 3).map((file) => file.path)).toEqual(["a.md", "a/x.md", "b.md"]);
      expect(capped.files.map((file) => file.path)).not.toContain("f499.md");
    } finally {
      await rm(manyRoot, { recursive: true, force: true });
    }
  });

  it("读取文本 / 图片原始字节，拒绝符号链接、越界、目录与非白名单类型", async () => {
    const realRoot = await prepareWorkspaceRoot(root);
    const text = await readWorkspaceAttachmentRaw(realRoot!, "prd.md");
    expect(text).toMatchObject({ ok: true, kind: "text", path: "prd.md", content: "line1\nline2\nline3\n" });
    if (!text.ok) throw new Error("expected ok");
    expect(text.size).toBe(18);

    const image = await readWorkspaceAttachmentRaw(realRoot!, "image.png");
    expect(image.ok).toBe(true);
    if (!image.ok || image.kind !== "image") throw new Error("expected image");
    expect(image.path).toBe("image.png");
    expect(image.size).toBe(15);
    expect(image.bytes.length).toBe(15);

    const nested = await readWorkspaceAttachmentRaw(realRoot!, "sub/nested.md");
    expect(nested).toMatchObject({ ok: true, kind: "text", content: "nested" });

    expect(await readWorkspaceAttachmentRaw(realRoot!, "../outside/secret.md")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, join(root, "prd.md"))).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "escape.md")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "alias.txt")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "sub")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "old.doc")).toMatchObject({ ok: false, code: "unsupported" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "doc.sqraft")).toMatchObject({ ok: false, code: "unsupported" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "binary.txt")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "invalid.txt")).toMatchObject({ ok: false, code: "unreadable" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "big.md")).toMatchObject({ ok: false, code: "too_large" });
    expect(await readWorkspaceAttachmentRaw(realRoot!, "missing.md")).toMatchObject({ ok: false, code: "unreadable" });
  });
});
