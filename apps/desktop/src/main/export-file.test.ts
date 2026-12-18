import { describe, expect, it, vi } from "vitest";
import {
  ensureExportExtension,
  normalizeExportFormat,
  performExportFile,
  type ExportFileDeps,
} from "./export-file";

const BYTES = new Uint8Array([1, 2, 3]);

function baseDeps(overrides: Partial<ExportFileDeps> = {}): ExportFileDeps {
  return {
    pick: vi.fn(async () => "/tmp/稿"),
    write: vi.fn(async () => undefined),
    messageOf: (error) => (error instanceof Error ? error.message : String(error)),
    formatError: (detail) => `导出失败：${detail}`,
    onOk: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
}

describe("导出格式与扩展名", () => {
  it("只认 svg / pptx，其余退回 png", () => {
    expect(normalizeExportFormat("svg")).toBe("svg");
    expect(normalizeExportFormat("pptx")).toBe("pptx");
    expect(normalizeExportFormat("png")).toBe("png");
    expect(normalizeExportFormat("exe")).toBe("png");
    expect(normalizeExportFormat(undefined)).toBe("png");
  });

  it("PPTX 自动补 .pptx（大小写不敏感），PNG / SVG 保持原样", () => {
    expect(ensureExportExtension("/tmp/稿", "pptx")).toBe("/tmp/稿.pptx");
    expect(ensureExportExtension("/tmp/稿.pptx", "pptx")).toBe("/tmp/稿.pptx");
    expect(ensureExportExtension("/tmp/稿.PPTX", "pptx")).toBe("/tmp/稿.PPTX");
    expect(ensureExportExtension("/tmp/稿", "png")).toBe("/tmp/稿");
    expect(ensureExportExtension("/tmp/稿.png", "svg")).toBe("/tmp/稿.png");
  });
});

describe("单文件导出落盘", () => {
  it("保存框取消：不写盘、不报错、无日志", async () => {
    const deps = baseDeps({ pick: vi.fn(async () => null) });
    const result = await performExportFile({ suggestedName: "稿.pptx", bytes: BYTES, format: "pptx" }, deps);
    expect(result).toEqual({ status: "canceled" });
    expect(deps.write).not.toHaveBeenCalled();
    expect(deps.onOk).not.toHaveBeenCalled();
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it("成功：补扩展名、原子写、返回文件名与字节数", async () => {
    const deps = baseDeps();
    const result = await performExportFile({ suggestedName: "稿.pptx", bytes: BYTES, format: "pptx" }, deps);
    expect(result).toEqual({ status: "ok", path: "/tmp/稿.pptx", name: "稿.pptx", mtimeMs: 0 });
    expect(deps.write).toHaveBeenCalledWith("/tmp/稿.pptx", BYTES);
    expect(deps.onOk).toHaveBeenCalledWith("/tmp/稿.pptx", 3);
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it("写入失败：返回带格式化的错误、已有文件不动（不抛异常）", async () => {
    const deps = baseDeps({
      write: vi.fn(async () => {
        throw new Error("EACCES");
      }),
    });
    const result = await performExportFile({ suggestedName: "稿.pptx", bytes: BYTES, format: "pptx" }, deps);
    expect(result).toEqual({ status: "error", message: "导出失败：EACCES" });
    expect(deps.onError).toHaveBeenCalledWith("/tmp/稿.pptx", "EACCES");
    expect(deps.onOk).not.toHaveBeenCalled();
  });

  it("按格式把过滤器对应的 suggestedName 交给保存框", async () => {
    const pick = vi.fn(async () => "/tmp/a.png");
    const deps = baseDeps({ pick });
    await performExportFile({ suggestedName: "稿.png", bytes: BYTES, format: "png" }, deps);
    expect(pick).toHaveBeenCalledWith("稿.png", "png");
  });
});
