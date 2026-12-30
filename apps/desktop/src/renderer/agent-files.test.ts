import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AiExtractAttachmentInput,
  AiExtractAttachmentResult,
  AiWorkspaceAttachmentListResult,
  AiWorkspaceAttachmentReadInput,
  AiWorkspaceAttachmentReadResult,
  AiWorkspaceListResult,
  AiWorkspaceReadResult,
  AiWorkspaceWriteResult,
} from "../shared/ipc";
import { MAX_AI_DOCUMENT_BYTES, MAX_AI_FILE_BYTES } from "../shared/ai-files";

const readWorkspaceFile = vi.fn<(input: { root: string; path: string; startLine?: number; endLine?: number }) => Promise<AiWorkspaceReadResult>>();
const listWorkspaceFiles = vi.fn<(root: string) => Promise<AiWorkspaceListResult>>();
const listWorkspaceAttachments = vi.fn<(root: string) => Promise<AiWorkspaceAttachmentListResult>>();
const readWorkspaceAttachment = vi.fn<(input: AiWorkspaceAttachmentReadInput) => Promise<AiWorkspaceAttachmentReadResult>>();
const writeDesignSpec = vi.fn<(root: string, content: string) => Promise<AiWorkspaceWriteResult>>();
const extractAttachment = vi.fn<(input: AiExtractAttachmentInput) => Promise<AiExtractAttachmentResult>>();

vi.stubGlobal("window", {
  sqraft: {
    platform: "darwin",
    ai: {
      readWorkspaceFile,
      listWorkspaceFiles,
      listWorkspaceAttachments,
      readWorkspaceAttachment,
      writeDesignSpec,
      extractAttachment,
    },
  },
});

const {
  attachedFilesMap,
  attachAgentFiles,
  attachWorkspaceFile,
  attachmentParsingMap,
  buildAttachmentInjection,
  cachedDesignSpec,
  clearAgentFiles,
  designSpecUi,
  discardQueuedAttachments,
  filesForTab,
  hasPendingAttachments,
  isParsingAttachments,
  markAttachmentsInjected,
  markAttachmentsQueued,
  pendingAttachmentsForTab,
  refreshDesignSpec,
  removeAgentFile,
  runAgentFileTool,
  updateDesignSpecInjection,
  validateWorkspaceAttachment,
  visibleFileAttachmentsForTab,
  workspaceRootOfPath,
} = await import("./agent-files");
const { classifyAgentInputFiles } = await import("./agent-input");
const { createDocTab, resetSessions } = await import("./sessions");
const { toastUi } = await import("./toast");
const { createEmptyDoc } = await import("@sqraft/core");

function textFile(name: string, content: string): File {
  return new File([content], name, { type: "text/markdown" });
}

let seq = 0;
function newTab(file: { path?: string; name?: string } = {}) {
  seq += 1;
  return createDocTab(createEmptyDoc(), { name: `doc-${seq}.sqraft`, ...file });
}

beforeEach(() => {
  resetSessions();
  readWorkspaceFile.mockReset();
  listWorkspaceFiles.mockReset();
  listWorkspaceAttachments.mockReset();
  readWorkspaceAttachment.mockReset();
  writeDesignSpec.mockReset();
  extractAttachment.mockReset();
  toastUi.visible = false;
  toastUi.message = "";
  for (const id of Object.keys(attachedFilesMap)) delete attachedFilesMap[id];
  for (const id of Object.keys(designSpecUi)) delete designSpecUi[id];
  for (const id of Object.keys(attachmentParsingMap)) delete attachmentParsingMap[id];
});

describe("Agent 本地文件上下文", () => {
  it("工作区根目录取当前文档所在目录（Unix / Windows）", () => {
    expect(workspaceRootOfPath("/Users/me/project/doc.sqraft")).toBe("/Users/me/project");
    expect(workspaceRootOfPath("C:\\Users\\me\\project\\doc.sqraft")).toBe("C:\\Users\\me\\project");
    expect(workspaceRootOfPath(null)).toBeNull();
  });

  it("文本附件只存在会话内存，可读取、自动待注入并移除", async () => {
    const tab = newTab();
    await attachAgentFiles(tab.id, [textFile("prd.md", "需求：卡片更透气")]);
    expect(filesForTab(tab.id)[0]).toMatchObject({
      name: "prd.md",
      kind: "text",
      status: "ready",
      injected: false,
    });
    expect(hasPendingAttachments(tab.id)).toBe(true);
    const result = JSON.parse(
      await runAgentFileTool(tab, "read_file", { path: "@attached/prd.md", startLine: 1, endLine: 1 }),
    ) as { ok: boolean; path: string; content: string; totalLines: number };
    expect(result).toMatchObject({ ok: true, path: "@attached/prd.md", content: "需求：卡片更透气", totalLines: 1 });
    markAttachmentsInjected(tab.id, [filesForTab(tab.id)[0]!.id]);
    expect(filesForTab(tab.id)[0]?.injected).toBe(true);
    expect(hasPendingAttachments(tab.id)).toBe(false);
    removeAgentFile(tab.id, filesForTab(tab.id)[0]!.id);
    expect(filesForTab(tab.id)).toHaveLength(0);
  });

  it("Word / PPT / PDF 附件经主进程解析，解析期间显示 parsing 状态", async () => {
    const tab = newTab();
    let resolveExtract: ((value: AiExtractAttachmentResult) => void) | null = null;
    extractAttachment.mockImplementation(
      () =>
        new Promise<AiExtractAttachmentResult>((resolve) => {
          resolveExtract = resolve;
        }),
    );
    const pending = attachAgentFiles(tab.id, [
      new File([new Uint8Array([1, 2, 3])], "spec.pdf", { type: "application/pdf" }),
    ]);
    expect(isParsingAttachments(tab.id)).toBe(true);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "spec.pdf", kind: "pdf", status: "parsing" });
    expect(hasPendingAttachments(tab.id)).toBe(false);
    await vi.waitFor(() => expect(extractAttachment).toHaveBeenCalledTimes(1));
    const call = extractAttachment.mock.calls[0]![0];
    expect(call.name).toBe("spec.pdf");
    expect(Array.from(call.bytes)).toEqual([1, 2, 3]);
    resolveExtract!({ ok: true, kind: "pdf", content: "PDF 正文", pages: 3, truncated: false });
    await pending;
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(filesForTab(tab.id)[0]).toMatchObject({
      name: "spec.pdf",
      kind: "pdf",
      status: "ready",
      content: "PDF 正文",
      pages: 3,
      truncated: false,
    });
    const result = JSON.parse(await runAgentFileTool(tab, "read_file", { path: "@attached/spec.pdf" })) as {
      content: string;
      kind: string;
      pages: number;
    };
    expect(result).toMatchObject({ content: "PDF 正文", kind: "pdf", pages: 3 });
  });

  it("移除解析中的占位立即释放阻塞；旧解析完成不会影响新会话的新附件计数", async () => {
    const tab = newTab();
    const resolvers: Array<(value: AiExtractAttachmentResult) => void> = [];
    extractAttachment.mockImplementation(
      () =>
        new Promise<AiExtractAttachmentResult>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    // 场景 1：移除解析中的占位
    const pendingFirst = attachAgentFiles(tab.id, [
      new File([new Uint8Array([1])], "one.pdf", { type: "application/pdf" }),
    ]);
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    expect(isParsingAttachments(tab.id)).toBe(true);
    const firstId = filesForTab(tab.id)[0]!.id;
    removeAgentFile(tab.id, firstId);
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(filesForTab(tab.id)).toHaveLength(0);
    resolvers[0]!({ ok: true, kind: "pdf", content: "旧结果", pages: 1, truncated: false });
    await pendingFirst;
    expect(filesForTab(tab.id)).toHaveLength(0);

    // 场景 2：清空（模拟新会话）后立即附加新文件，旧任务完成不能清掉新任务计数
    const pendingOld = attachAgentFiles(tab.id, [
      new File([new Uint8Array([1])], "old.pdf", { type: "application/pdf" }),
    ]);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    clearAgentFiles(tab.id);
    const pendingNew = attachAgentFiles(tab.id, [
      new File([new Uint8Array([2])], "new.pdf", { type: "application/pdf" }),
    ]);
    await vi.waitFor(() => expect(resolvers).toHaveLength(3));
    expect(isParsingAttachments(tab.id)).toBe(true);
    resolvers[1]!({ ok: true, kind: "pdf", content: "旧任务", pages: 1, truncated: false });
    await pendingOld;
    // 旧任务完成不应让新任务的解析状态提前结束
    expect(isParsingAttachments(tab.id)).toBe(true);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "new.pdf", status: "parsing" });
    resolvers[2]!({ ok: true, kind: "pdf", content: "新任务", pages: 1, truncated: false });
    await pendingNew;
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "new.pdf", status: "ready", content: "新任务" });
  });

  it("解析失败时移除占位并提示对应错误", async () => {
    const tab = newTab();
    extractAttachment.mockResolvedValue({ ok: false, code: "scanned", error: "扫描件" });
    await attachAgentFiles(tab.id, [
      new File([new Uint8Array([1, 2])], "scan.pdf", { type: "application/pdf" }),
    ]);
    expect(filesForTab(tab.id)).toHaveLength(0);
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(toastUi.visible).toBe(true);
    expect(toastUi.message).toContain("扫描件");
  });

  it("旧版 .doc/.ppt 与不支持类型会被拒绝且不写入附件列表", async () => {
    const tab = newTab();
    await attachAgentFiles(tab.id, [
      new File([new Uint8Array([1])], "old.doc", { type: "application/msword" }),
    ]);
    expect(filesForTab(tab.id)).toHaveLength(0);
    expect(toastUi.visible).toBe(true);
    expect(toastUi.message).toContain(".doc");
    toastUi.message = "";
    await attachAgentFiles(tab.id, [
      new File([new Uint8Array([1])], "archive.zip", { type: "application/zip" }),
    ]);
    expect(filesForTab(tab.id)).toHaveLength(0);
    expect(toastUi.message).toContain("不支持");
  });

  it("未保存文档没有工作区，list_files 返回 hasWorkspace=false", async () => {
    const tab = newTab();
    const result = JSON.parse(await runAgentFileTool(tab, "list_files", {})) as {
      ok: boolean;
      hasWorkspace: boolean;
      files: string[];
    };
    expect(result).toMatchObject({ ok: true, hasWorkspace: false, files: [] });
    expect(listWorkspaceFiles).not.toHaveBeenCalled();
  });

  it("同目录 design.md 完整加载（不因长度截断），附加同名文件可覆盖、移除后恢复伴生文件", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    const long = "x".repeat(20_000);
    readWorkspaceFile.mockResolvedValue({
      ok: true,
      path: "design.md",
      content: long,
      startLine: 1,
      endLine: 2500,
      totalLines: 2500,
      truncated: false,
      mtimeMs: 10,
    });
    const spec = await refreshDesignSpec(tab.id);
    expect(readWorkspaceFile).toHaveBeenCalledWith({
      root: "/tmp/project",
      path: "design.md",
      full: true,
    });
    expect(spec?.content.length).toBe(20_000);
    expect(spec?.truncated).toBe(false);
    expect(designSpecUi[tab.id]).toEqual({
      loaded: true,
      source: "design.md",
      truncated: false,
      injectedChars: 20_000,
      totalChars: 20_000,
    });
    updateDesignSpecInjection(tab.id, { truncated: true, injectedChars: 12_345, totalChars: 20_000 });
    expect(designSpecUi[tab.id]).toMatchObject({
      truncated: true,
      injectedChars: 12_345,
      totalChars: 20_000,
    });

    await attachAgentFiles(tab.id, [textFile("design.md", "# Attached rules")]);
    expect(cachedDesignSpec(tab.id)).toMatchObject({ content: "# Attached rules", source: "@attached/design.md" });
    expect(filesForTab(tab.id)[0]?.name).toBe("design.md");
    // design.md 由系统提示注入，不进入用户消息附件自动注入队列
    expect(pendingAttachmentsForTab(tab.id)).toHaveLength(0);
    removeAgentFile(tab.id, filesForTab(tab.id)[0]!.id);
    await Promise.resolve();
    await Promise.resolve();
    expect(cachedDesignSpec(tab.id)?.source).toBe("design.md");
    clearAgentFiles(tab.id);
    expect(designSpecUi[tab.id]).toBeUndefined();
  });

  it("附件自动注入块包含元数据、预算截断提示，且均分预算", () => {
    const files = [
      {
        id: "f1",
        name: "prd.pdf",
        size: 1000,
        kind: "pdf" as const,
        status: "ready" as const,
        content: "A".repeat(5000),
        pages: 12,
        injected: false,
      },
      {
        id: "f2",
        name: "deck.pptx",
        size: 2000,
        kind: "pptx" as const,
        status: "ready" as const,
        content: "B".repeat(5000),
        pages: 30,
        truncated: true,
        injected: false,
      },
      {
        id: "f3",
        name: "design.md",
        size: 10,
        kind: "text" as const,
        status: "ready" as const,
        content: "# spec",
        injected: false,
      },
    ];
    const block = buildAttachmentInjection(files, 4_000);
    expect(block).toContain("--- File: prd.pdf (pdf, 12 pages) ---");
    expect(block).toContain("--- File: deck.pptx (pptx, 30 pages, source truncated) ---");
    expect(block).not.toContain("design.md");
    expect(block).toContain('Use read_file with path "@attached/prd.pdf"');
    expect(block).toContain('Use read_file with path "@attached/deck.pptx"');
    // 2 个附件均分 4000 字符预算，各 2000
    expect(block).toContain("A".repeat(2000));
    expect(block).not.toContain("A".repeat(2001));
  });

  it("read_file 读取工作区文件并透传行范围", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    readWorkspaceFile.mockResolvedValue({
      ok: true,
      path: "prd.md",
      content: "第二行",
      startLine: 2,
      endLine: 2,
      totalLines: 3,
      truncated: true,
    });
    const result = JSON.parse(await runAgentFileTool(tab, "read_file", { path: "prd.md", startLine: 2, endLine: 2 })) as {
      ok: boolean;
      content: string;
    };
    expect(readWorkspaceFile).toHaveBeenCalledWith({
      root: "/tmp/project",
      path: "prd.md",
      startLine: 2,
      endLine: 2,
    });
    expect(result.content).toBe("第二行");
  });

  it("write_file 只允许 design.md，原子写后刷新上下文并同步附加文件内容", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    await attachAgentFiles(tab.id, [textFile("design.md", "old")]);
    writeDesignSpec.mockResolvedValue({ ok: true, path: "design.md", bytes: 5, mtimeMs: 2 });
    readWorkspaceFile.mockResolvedValue({
      ok: true,
      path: "design.md",
      content: "new",
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      truncated: false,
    });
    await expect(runAgentFileTool(tab, "write_file", { path: "README.md", content: "x" })).rejects.toThrow("design.md");
    expect(writeDesignSpec).not.toHaveBeenCalled();
    const result = JSON.parse(await runAgentFileTool(tab, "write_file", { path: "design.md", content: "new" })) as {
      ok: boolean;
      bytes: number;
    };
    expect(writeDesignSpec).toHaveBeenCalledWith("/tmp/project", "new");
    expect(result).toMatchObject({ ok: true, bytes: 5 });
    expect(filesForTab(tab.id)[0]?.content).toBe("new");
  });

  it("未保存文档禁止写 design.md；未知参数被拒绝", async () => {
    const tab = newTab();
    await expect(runAgentFileTool(tab, "write_file", { path: "design.md", content: "x" })).rejects.toThrow("保存");
    await expect(runAgentFileTool(tab, "list_files", { extra: true })).rejects.toThrow("未知参数");
  });

  it("@ 选中工作区文件：相对路径作附件名、解析中占位、完成后可注入并用 @attached/相对路径 读取", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    let resolveRead: ((value: AiWorkspaceAttachmentReadResult) => void) | null = null;
    readWorkspaceAttachment.mockImplementation(
      () =>
        new Promise<AiWorkspaceAttachmentReadResult>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const pending = attachWorkspaceFile(tab.id, "/tmp/project", {
      path: "docs/brief.pdf",
      kind: "pdf",
      size: 123,
    });
    expect(readWorkspaceAttachment).toHaveBeenCalledWith({ root: "/tmp/project", path: "docs/brief.pdf" });
    expect(filesForTab(tab.id)[0]).toMatchObject({
      name: "docs/brief.pdf",
      kind: "pdf",
      status: "parsing",
      mention: true,
    });
    expect(isParsingAttachments(tab.id)).toBe(true);
    expect(hasPendingAttachments(tab.id)).toBe(false);
    resolveRead!({
      ok: true,
      kind: "pdf",
      path: "docs/brief.pdf",
      content: "PDF 正文",
      pages: 3,
      truncated: false,
      size: 123,
    });
    await pending;
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(filesForTab(tab.id)[0]).toMatchObject({
      name: "docs/brief.pdf",
      status: "ready",
      content: "PDF 正文",
      pages: 3,
      truncated: false,
      mention: true,
    });
    expect(pendingAttachmentsForTab(tab.id)).toHaveLength(1);
    expect(hasPendingAttachments(tab.id)).toBe(true);
    const result = JSON.parse(
      await runAgentFileTool(tab, "read_file", { path: "@attached/docs/brief.pdf" }),
    ) as { ok: boolean; path: string; content: string; kind: string; pages: number };
    expect(result).toMatchObject({
      ok: true,
      path: "@attached/docs/brief.pdf",
      content: "PDF 正文",
      kind: "pdf",
      pages: 3,
    });
  });

  it("@ 选中文件解析失败移除占位、回报失败并提示对应错误", async () => {
    const tab = newTab();
    readWorkspaceAttachment.mockResolvedValue({ ok: false, code: "encrypted", error: "PDF 已加密" });
    const outcome = await attachWorkspaceFile(tab.id, "/tmp/project", {
      path: "secret.pdf",
      kind: "pdf",
      size: 100,
    });
    expect(outcome).toMatchObject({ ok: false, cancelled: false, code: "encrypted" });
    expect(filesForTab(tab.id)).toHaveLength(0);
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(toastUi.visible).toBe(true);
    expect(toastUi.message).toContain("加密");
  });

  it("@ 读取期间 token / 会话取消：移除占位、不提示、回报 cancelled", async () => {
    const tab = newTab();
    let cancelled = false;
    let resolveRead: ((value: AiWorkspaceAttachmentReadResult) => void) | null = null;
    readWorkspaceAttachment.mockImplementation(
      () =>
        new Promise<AiWorkspaceAttachmentReadResult>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const pending = attachWorkspaceFile(
      tab.id,
      "/tmp/project",
      { path: "notes.md", kind: "text", size: 3 },
      { isCancelled: () => cancelled },
    );
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "notes.md", status: "parsing" });
    cancelled = true;
    resolveRead!({ ok: false, code: "unreadable", error: "读失败" });
    await expect(pending).resolves.toEqual({ ok: false, cancelled: true });
    expect(filesForTab(tab.id)).toHaveLength(0);
    expect(isParsingAttachments(tab.id)).toBe(false);
    expect(toastUi.visible).toBe(false);
    expect(toastUi.message).toBe("");
  });

  it("@ 选中同路径 mention 文件时幂等返回成功，不重复读取也不新增 chip", async () => {
    const tab = newTab();
    readWorkspaceAttachment.mockResolvedValue({ ok: true, kind: "text", content: "old", truncated: false });
    await attachWorkspaceFile(tab.id, "/tmp/project", { path: "notes.md", kind: "text", size: 3 });
    const again = await attachWorkspaceFile(tab.id, "/tmp/project", {
      path: "notes.md",
      kind: "text",
      size: 3,
    });
    expect(again).toEqual({ ok: true });
    expect(readWorkspaceAttachment).toHaveBeenCalledTimes(1);
    expect(filesForTab(tab.id)).toHaveLength(1);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "notes.md", content: "old", status: "ready" });
    expect(validateWorkspaceAttachment(tab.id, { path: "notes.md", kind: "text", size: 3 })).toBe(false);
  });

  it("手动选择的同名附件被 @ 选中时替换为 mention 附件", async () => {
    const tab = newTab();
    await attachAgentFiles(tab.id, [textFile("notes.md", "manual")]);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "notes.md", status: "ready" });
    expect(filesForTab(tab.id)[0]?.mention).toBeUndefined();
    readWorkspaceAttachment.mockResolvedValue({ ok: true, kind: "text", content: "workspace", truncated: false });
    const outcome = await attachWorkspaceFile(tab.id, "/tmp/project", {
      path: "notes.md",
      kind: "text",
      size: 9,
    });
    expect(outcome).toEqual({ ok: true });
    expect(filesForTab(tab.id)).toHaveLength(1);
    expect(filesForTab(tab.id)[0]).toMatchObject({
      name: "notes.md",
      content: "workspace",
      status: "ready",
      mention: true,
    });
  });

  it("同步校验：文本 / 文档超限、满 8 个名额只 toast 不写入；同名替换不占新名额", async () => {
    const tab = newTab();
    expect(validateWorkspaceAttachment(tab.id, { path: "big.md", kind: "text", size: MAX_AI_FILE_BYTES + 1 })).toBe(false);
    expect(toastUi.message).toContain("1MB");
    expect(validateWorkspaceAttachment(tab.id, { path: "big.pdf", kind: "pdf", size: MAX_AI_DOCUMENT_BYTES + 1 })).toBe(false);
    expect(toastUi.message).toContain("20MB");

    const files = Array.from({ length: 8 }, (_, index) => textFile(`f${index}.md`, "x"));
    await attachAgentFiles(tab.id, files);
    expect(filesForTab(tab.id)).toHaveLength(8);
    toastUi.message = "";
    expect(validateWorkspaceAttachment(tab.id, { path: "extra.md", kind: "text", size: 1 })).toBe(false);
    expect(toastUi.message).toContain("8");
    expect(validateWorkspaceAttachment(tab.id, { path: "f0.md", kind: "text", size: 1 })).toBe(true);
  });

  it("@ 选中根目录 design.md：chip 显示但不覆盖自动设计规范，也不重复注入附件块；子目录 design.md 按普通附件注入", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    readWorkspaceFile.mockResolvedValue({
      ok: true,
      path: "design.md",
      content: "# Spec",
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      truncated: false,
    });
    await refreshDesignSpec(tab.id);
    expect(cachedDesignSpec(tab.id)?.source).toBe("design.md");

    readWorkspaceAttachment.mockResolvedValue({ ok: true, kind: "text", content: "# Spec", truncated: false });
    await attachWorkspaceFile(tab.id, "/tmp/project", { path: "design.md", kind: "text", size: 6 });
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "design.md", status: "ready", mention: true });
    expect(cachedDesignSpec(tab.id)?.source).toBe("design.md");
    expect(pendingAttachmentsForTab(tab.id)).toHaveLength(0);
    expect(buildAttachmentInjection(filesForTab(tab.id), 4_000)).toBe("");

    readWorkspaceAttachment.mockResolvedValue({ ok: true, kind: "text", content: "子目录文档", truncated: false });
    await attachWorkspaceFile(tab.id, "/tmp/project", { path: "docs/design.md", kind: "text", size: 15 });
    expect(pendingAttachmentsForTab(tab.id).map((file) => file.name)).toEqual(["docs/design.md"]);
    expect(buildAttachmentInjection(pendingAttachmentsForTab(tab.id), 4_000)).toContain("--- File: docs/design.md (text) ---");
  });

  it("附件生命周期：解析中 / 待发送可见，入队与已注入隐藏；入队条目可丢弃，已注入保留可读", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    await attachAgentFiles(tab.id, [textFile("prd.md", "PRD 需求")]);
    expect(visibleFileAttachmentsForTab(tab.id).map((file) => file.name)).toEqual(["prd.md"]);
    expect(pendingAttachmentsForTab(tab.id).map((file) => file.name)).toEqual(["prd.md"]);
    const id = filesForTab(tab.id)[0]!.id;

    markAttachmentsQueued(tab.id, [id], "q1");
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "prd.md", queuedFor: "q1" });
    expect(visibleFileAttachmentsForTab(tab.id)).toEqual([]);
    expect(pendingAttachmentsForTab(tab.id)).toEqual([]);
    expect(hasPendingAttachments(tab.id)).toBe(false);

    markAttachmentsInjected(tab.id, [id]);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "prd.md", injected: true });
    expect(filesForTab(tab.id)[0]?.queuedFor).toBeUndefined();
    expect(visibleFileAttachmentsForTab(tab.id)).toEqual([]);
    const read = JSON.parse(
      await runAgentFileTool(tab, "read_file", { path: "@attached/prd.md" }),
    ) as { content: string };
    expect(read.content).toBe("PRD 需求");

    // 已入队但未执行的附件被丢弃后不残留
    await attachAgentFiles(tab.id, [textFile("queued.md", "队列内容")]);
    const queuedId = filesForTab(tab.id).find((file) => file.name === "queued.md")!.id;
    markAttachmentsQueued(tab.id, [queuedId], "q2");
    discardQueuedAttachments(tab.id, new Set(["q2"]));
    expect(filesForTab(tab.id).some((file) => file.name === "queued.md")).toBe(false);
    expect(visibleFileAttachmentsForTab(tab.id)).toEqual([]);
  });

  it("已注入同名文件可再次附加；新附件注入后替换旧同名已注入记录", async () => {
    const tab = newTab();
    await attachAgentFiles(tab.id, [textFile("prd.md", "旧内容")]);
    const oldId = filesForTab(tab.id)[0]!.id;
    markAttachmentsInjected(tab.id, [oldId]);
    expect(visibleFileAttachmentsForTab(tab.id)).toEqual([]);

    // 发送后再次附加同名文件（草稿占用新名额，不替换旧的已注入记录）
    await attachAgentFiles(tab.id, [textFile("prd.md", "新内容")]);
    expect(filesForTab(tab.id)).toHaveLength(2);
    const pending = visibleFileAttachmentsForTab(tab.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ name: "prd.md", content: "新内容" });
    expect(pendingAttachmentsForTab(tab.id)).toHaveLength(1);

    markAttachmentsInjected(tab.id, [pending[0]!.id]);
    expect(filesForTab(tab.id)).toHaveLength(1);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "prd.md", content: "新内容", injected: true });
    const read = JSON.parse(
      await runAgentFileTool(tab, "read_file", { path: "@attached/prd.md" }),
    ) as { content: string };
    expect(read.content).toBe("新内容");
  });

  it("@ 已发送的同名文件可再次选中，新的待发送条目与旧已注入记录并存；再次发送时替换旧记录", async () => {
    const tab = newTab({ path: "/tmp/project/doc.sqraft", name: "doc.sqraft" });
    readWorkspaceAttachment.mockResolvedValueOnce({ ok: true, kind: "text", content: "第一次", truncated: false });
    await attachWorkspaceFile(tab.id, "/tmp/project", { path: "notes.md", kind: "text", size: 3 });
    markAttachmentsInjected(tab.id, [filesForTab(tab.id)[0]!.id]);
    expect(filesForTab(tab.id)[0]).toMatchObject({ name: "notes.md", injected: true, mention: true });

    expect(validateWorkspaceAttachment(tab.id, { path: "notes.md", kind: "text", size: 3 })).toBe(true);
    readWorkspaceAttachment.mockResolvedValueOnce({ ok: true, kind: "text", content: "第二次", truncated: false });
    const outcome = await attachWorkspaceFile(tab.id, "/tmp/project", {
      path: "notes.md",
      kind: "text",
      size: 3,
    });
    expect(outcome).toEqual({ ok: true });
    expect(readWorkspaceAttachment).toHaveBeenCalledTimes(2);
    expect(filesForTab(tab.id)).toHaveLength(2);
    const pending = visibleFileAttachmentsForTab(tab.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ name: "notes.md", content: "第二次", mention: true });
    expect(pending[0]?.injected).toBe(false);

    markAttachmentsInjected(tab.id, [pending[0]!.id]);
    expect(filesForTab(tab.id)).toHaveLength(1);
    expect(filesForTab(tab.id)[0]).toMatchObject({ content: "第二次", injected: true });
  });

  it("附件文件按图片 / 文本 / 文档 / 旧版 Office / 不支持分类", () => {
    const files = [
      new File(["x"], "a.png", { type: "image/png" }),
      new File(["x"], "prd.md", { type: "text/markdown" }),
      new File(["x"], "page.html", { type: "text/html" }),
      new File(["x"], "spec.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
      new File(["x"], "deck.pptx", {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
      new File(["x"], "doc.pdf", { type: "application/pdf" }),
      new File(["x"], "old.doc", { type: "application/msword" }),
      new File(["x"], "old.ppt", { type: "application/vnd.ms-powerpoint" }),
      new File(["x"], "archive.zip", { type: "application/zip" }),
    ];
    const grouped = classifyAgentInputFiles(files);
    expect(grouped.images.map((file) => file.name)).toEqual(["a.png"]);
    expect(grouped.textFiles.map((file) => file.name)).toEqual(["prd.md", "page.html"]);
    expect(grouped.documentFiles.map((file) => file.name)).toEqual(["spec.docx", "deck.pptx", "doc.pdf"]);
    expect(grouped.legacyOffice.map((file) => file.name)).toEqual(["old.doc", "old.ppt"]);
    expect(grouped.unsupported.map((file) => file.name)).toEqual(["archive.zip"]);
  });
});
