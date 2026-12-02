/**
 * 代理凭据的运行时存放处（ADR-0050）。
 *
 * 密码只在内存与 safeStorage 密文里存在；应答 `login` 之前必须核对主机与端口，
 * 否则任意一台返回 407 的服务器都能收到用户给代理配的账号密码。
 */
export interface ProxyCredentials {
  host: string;
  port: number;
  username: string;
  password: string;
}

let active: ProxyCredentials | null = null;

export function setActiveProxyCredentials(next: ProxyCredentials | null): void {
  active = next;
}

/**
 * 给这次认证挑凭据：必须是代理（不是站点），且主机 / 端口与当前配置一致。
 * 返回 null 表示"这不是我们要应答的认证"，调用方应保持默认行为（拒绝）。
 *
 * `isProxy` 只接受**明确的 true**：Electron 没给出这个字段时按"不确定"处理。
 * 宁可让用户看到一次认证失败，也不要把代理密码交给一台只会返回 407 的服务器。
 */
export function proxyCredentialsFor(authInfo: {
  isProxy?: boolean;
  host?: string;
  port?: number;
}): { username: string; password: string } | null {
  if (!active) return null;
  if (authInfo.isProxy !== true) return null;
  const host = (authInfo.host ?? "").toLowerCase();
  if (!host || host !== active.host.toLowerCase()) return null;
  if (typeof authInfo.port === "number" && authInfo.port !== active.port) return null;
  return { username: active.username, password: active.password };
}
