// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { UpdatePhase } from "../shared/ipc";
import { locale } from "./i18n";
import { bannerKindOf, updateIncompatible, updateStatusText, updateUi } from "./update";

beforeEach(() => {
  locale.value = "zh-CN";
  Object.assign(updateUi, {
    phase: "incompatible",
    currentVersion: "0.1.2",
    latestVersion: "0.2.0",
    notes: null,
    publishedAt: null,
    minOS: "12.0",
    progress: 0,
    message: null,
    readyAt: null,
    supported: true,
    autoDownload: true,
    dismissedVersion: null,
  });
});

describe("更新状态文案", () => {
  it("incompatible 同时给出新版本与系统要求", () => {
    expect(updateIncompatible.value).toBe(true);
    expect(updateStatusText()).toContain("0.2.0");
    expect(updateStatusText()).toContain("12.0");
  });

  it("其他阶段不受 minOS 影响", () => {
    updateUi.phase = "up-to-date";
    expect(updateStatusText()).toContain("已是最新");
  });
});

describe("更新横幅", () => {
  it("只在可操作的三个阶段出现", () => {
    expect(bannerKindOf("ready", "0.2.0", null)).toBe("ready");
    expect(bannerKindOf("available", "0.2.0", null)).toBe("available");
    expect(bannerKindOf("incompatible", "0.2.0", null)).toBe("incompatible");
  });

  it("下载中、已最新、出错等阶段不打扰", () => {
    const quiet: UpdatePhase[] = [
      "dev",
      "unsupported",
      "idle",
      "checking",
      "up-to-date",
      "waiting",
      "downloading",
      "error",
    ];
    for (const phase of quiet) expect(bannerKindOf(phase, "0.2.0", null)).toBeNull();
  });

  it("关闭过的同一版本不再出现，出现更新版本重新提示", () => {
    expect(bannerKindOf("ready", "0.2.0", "0.2.0")).toBeNull();
    expect(bannerKindOf("ready", "0.3.0", "0.2.0")).toBe("ready");
  });

  it("没有新版本号时永不显示", () => {
    expect(bannerKindOf("ready", null, null)).toBeNull();
  });
});
