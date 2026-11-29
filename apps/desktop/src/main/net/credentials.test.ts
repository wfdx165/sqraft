import { beforeEach, describe, expect, it } from "vitest";
import { proxyCredentialsFor, setActiveProxyCredentials } from "./credentials";

/** 代理认证只应答"我们配的那一台"，且必须是明确的 isProxy。 */
describe("代理凭据的应答范围", () => {
  beforeEach(() => {
    setActiveProxyCredentials({ host: "Proxy.Local", port: 7890, username: "u", password: "p" });
  });

  it("主机与端口都匹配的代理认证交出凭据", () => {
    expect(proxyCredentialsFor({ isProxy: true, host: "proxy.local", port: 7890 })).toEqual({
      username: "u",
      password: "p",
    });
  });

  it("isProxy 不是明确的 true 一律拒绝（站点 401 / 未知）", () => {
    expect(proxyCredentialsFor({ isProxy: false, host: "proxy.local", port: 7890 })).toBeNull();
    expect(proxyCredentialsFor({ host: "proxy.local", port: 7890 })).toBeNull();
  });

  it("主机或端口不一致时拒绝", () => {
    expect(proxyCredentialsFor({ isProxy: true, host: "evil.local", port: 7890 })).toBeNull();
    expect(proxyCredentialsFor({ isProxy: true, host: "proxy.local", port: 8080 })).toBeNull();
    expect(proxyCredentialsFor({ isProxy: true, host: "", port: 7890 })).toBeNull();
    // 没给端口时无法排除，按主机判断
    expect(proxyCredentialsFor({ isProxy: true, host: "proxy.local" })).toEqual({ username: "u", password: "p" });
  });

  it("没有配置凭据时一律返回 null", () => {
    setActiveProxyCredentials(null);
    expect(proxyCredentialsFor({ isProxy: true, host: "proxy.local", port: 7890 })).toBeNull();
  });
});
