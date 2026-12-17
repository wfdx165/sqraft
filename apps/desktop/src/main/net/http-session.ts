/**
 * 主进程出网专用的无缓存 session。
 *
 * Electron `net.request` 默认挂 `session.defaultSession`，Chromium 的 HTTP 缓存默认开启；
 * 账号接口 / 更新检查 / 图片重新抓取复用到旧响应（含旧 301/302）会静默给出过期结果。
 * `net.request` 没有单请求关闭缓存的选项，只能在 session 层传 `cache: false`。
 *
 * 代理配置不继承默认 session，`main/net/proxy.ts` 会对这个 session 同步 `setProxy`。
 */
import { session, type Session } from "electron";

export const NET_PARTITION = "sqraft-http";

let cached: Session | null = null;

export function netSession(): Session {
  cached ??= session.fromPartition(NET_PARTITION, { cache: false });
  return cached;
}
