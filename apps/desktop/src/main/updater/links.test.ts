import { describe, expect, it } from "vitest";
import { downloadPageUrl } from "./links";

describe("更新下载页链接", () => {
  it("统一落到官网下载页，不再区分阶段", () => {
    expect(downloadPageUrl()).toBe("https://sqraft.design/download");
  });
});
