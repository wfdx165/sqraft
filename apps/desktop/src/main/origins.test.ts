import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

import { resolveOrigins } from "./origins";

describe("站点地址解析", () => {
  it("dev 环境允许用环境变量覆盖", () => {
    expect(
      resolveOrigins({
        isPackaged: false,
        env: { SQRAFT_APP_ORIGIN: "http://localhost:4000", SQRAFT_API_ORIGIN: "http://127.0.0.1:9000" },
      }),
    ).toEqual({ appOrigin: "http://localhost:4000", apiOrigin: "http://127.0.0.1:9000" });
  });

  it("打包版忽略环境变量，固定使用生产地址", () => {
    const origins = resolveOrigins({
      isPackaged: true,
      env: { SQRAFT_APP_ORIGIN: "http://evil.example", SQRAFT_API_ORIGIN: "http://evil.example/api" },
    });
    expect(origins).toEqual({ appOrigin: "https://sqraft.design", apiOrigin: "https://sqraft.design" });
    // 生产 API 与官网同源（接口路径 /api/front/…）：防止以后再漂移出独立子域
    expect(origins.apiOrigin).toBe(origins.appOrigin);
  });
});
