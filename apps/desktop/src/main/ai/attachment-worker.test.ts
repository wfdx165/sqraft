import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { runAttachmentWorkerRequest } from "./attachment-worker";
import { cjkPdf } from "./attachment-fixtures";

describe("附件解析 worker 请求", () => {
  it("在非 Electron 进程里可安全导入，并把错误码按原样返回", async () => {
    const legacy = await runAttachmentWorkerRequest({
      id: 1,
      name: "old.doc",
      bytes: new Uint8Array([1]),
      pdfjsBaseDir: null,
    });
    expect(legacy).toMatchObject({ ok: false, code: "legacy_office" });
    const unsupported = await runAttachmentWorkerRequest({
      id: 2,
      name: "a.zip",
      bytes: new Uint8Array([1]),
      pdfjsBaseDir: null,
    });
    expect(unsupported).toMatchObject({ ok: false, code: "unsupported" });
  });

  it("通过 pdfjsBaseDir 找到 CMap 资源并提取中文 PDF", async () => {
    const require = createRequire(import.meta.url);
    const baseDir = dirname(require.resolve("pdfjs-dist/package.json"));
    const result = await runAttachmentWorkerRequest({
      id: 3,
      name: "cjk.pdf",
      bytes: cjkPdf(),
      pdfjsBaseDir: baseDir,
    });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("你好");
  });
});
