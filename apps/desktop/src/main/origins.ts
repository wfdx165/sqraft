/**
 * 账号 / 更新用到的两个站点地址（可按开发环境覆盖）。
 *
 * 生产：`https://sqraft.design` / `https://api.sqraft.design`
 * 开发：`http://localhost:5173` / `http://127.0.0.1:8080`
 *
 * 打包版忽略环境变量：避免本机用 `SQRAFT_API_ORIGIN` 把登录 / 更新接口指向假服务。
 */
import { app } from "electron";

export interface Origins {
  appOrigin: string;
  apiOrigin: string;
}

/** 纯函数解析，便于测试打包版与 dev 的差别。 */
export function resolveOrigins(input: {
  isPackaged: boolean;
  env: Record<string, string | undefined>;
}): Origins {
  if (input.isPackaged) {
    return { appOrigin: "https://sqraft.design", apiOrigin: "https://api.sqraft.design" };
  }
  return {
    appOrigin: input.env.SQRAFT_APP_ORIGIN ?? "http://localhost:5173",
    apiOrigin: input.env.SQRAFT_API_ORIGIN ?? "http://127.0.0.1:8080",
  };
}

export function appOrigin(): string {
  return resolveOrigins({ isPackaged: app.isPackaged, env: process.env }).appOrigin;
}

export function apiOrigin(): string {
  return resolveOrigins({ isPackaged: app.isPackaged, env: process.env }).apiOrigin;
}
