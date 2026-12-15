/**
 * 同源校验（纯函数，不碰 Electron）：账号接口与事件流只允许访问配置好的 API origin。
 * 独立成文件是为了让 `account/api.ts` / `account/events.ts` 在 Node 测试里不引入 Electron。
 */
export type OriginPolicy = (url: URL) => boolean;

export function sameOriginPolicy(baseUrl: string): OriginPolicy {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return () => false;
  }
  return (url) => url.origin === base.origin;
}
