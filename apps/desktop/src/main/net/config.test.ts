import { describe, expect, it } from "vitest";
import {
  bypassRulesText,
  checkProxyUrl,
  classifyNetworkError,
  envProxyOf,
  errorChainText,
  isAcceptableRedirect,
  normalizeBypass,
  normalizeStoredNetwork,
  parseNoProxy,
  proxyAddressText,
  proxyHintOf,
  resolveProxy,
} from "./config";

describe("代理地址校验", () => {
  it("接受 http / https / socks5，缺省端口按协议补齐", () => {
    expect(checkProxyUrl("http://127.0.0.1:7890")).toEqual({
      ok: true,
      address: { scheme: "http", host: "127.0.0.1", port: 7890 },
    });
    expect(checkProxyUrl("socks5://127.0.0.1:1080")).toEqual({
      ok: true,
      address: { scheme: "socks5", host: "127.0.0.1", port: 1080 },
    });
    expect(checkProxyUrl("https://proxy.example.com")).toEqual({
      ok: true,
      address: { scheme: "https", host: "proxy.example.com", port: 443 },
    });
  });

  it("拒绝分协议写法、缺协议、路径与凭据", () => {
    expect(checkProxyUrl("127.0.0.1:7890").ok).toBe(false);
    expect(checkProxyUrl("http=127.0.0.1:7890;https=127.0.0.1:7890").ok).toBe(false);
    expect(checkProxyUrl("http://127.0.0.1:7890/pac")).toEqual({ ok: false, problem: "path" });
    expect(checkProxyUrl("http://user:pass@127.0.0.1:7890")).toEqual({ ok: false, problem: "credentials" });
    expect(checkProxyUrl("http://127.0.0.1:70000")).toEqual({ ok: false, problem: "port" });
    expect(checkProxyUrl("ftp://127.0.0.1:21")).toEqual({ ok: false, problem: "scheme" });
    expect(checkProxyUrl("").ok).toBe(false);
  });

  it("IPv6 展示时带方括号", () => {
    expect(proxyAddressText({ scheme: "http", host: "::1", port: 7890 })).toBe("http://[::1]:7890");
  });
});

describe("绕过列表", () => {
  it("过滤空值、重复与含空格的写法", () => {
    expect(normalizeBypass(["*.corp.example", " ", "*.corp.example", "bad rule", "10.0.0.0/8"])).toEqual([
      "*.corp.example",
      "10.0.0.0/8",
    ]);
  });

  it("Always 带上回环与 <local>", () => {
    expect(bypassRulesText(["*.corp.example"])).toBe("<local>,127.0.0.1,*.corp.example");
  });

  it("NO_PROXY 支持逗号与 *", () => {
    expect(parseNoProxy("localhost, .corp.example")).toEqual({
      rules: ["localhost", ".corp.example"],
      bypassAll: false,
    });
    expect(parseNoProxy("*")).toEqual({ rules: [], bypassAll: true });
  });
});

describe("环境变量", () => {
  it("优先级 HTTPS_PROXY > HTTP_PROXY > ALL_PROXY", () => {
    expect(envProxyOf({ HTTP_PROXY: "http://a:1", HTTPS_PROXY: "http://b:2" })).toEqual({
      variable: "HTTPS_PROXY",
      url: "http://b:2",
    });
    expect(envProxyOf({ ALL_PROXY: "socks5://c:3" })).toEqual({ variable: "ALL_PROXY", url: "socks5://c:3" });
    expect(envProxyOf({})).toBeNull();
  });
});

describe("生效配置", () => {
  it("手动模式优先于环境变量", () => {
    const resolved = resolveProxy({
      prefs: { mode: "manual", url: "http://127.0.0.1:7890", bypass: ["*.corp.example"] },
      env: { HTTPS_PROXY: "http://127.0.0.1:9999" },
    });
    expect(resolved.source).toBe("manual");
    expect(resolved.config).toEqual({
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:7890",
      proxyBypassRules: "<local>,127.0.0.1,*.corp.example",
    });
    expect(resolved.display).toBe("http://127.0.0.1:7890");
  });

  it("直连档不受环境变量影响", () => {
    const resolved = resolveProxy({ prefs: { mode: "direct" }, env: { HTTPS_PROXY: "http://127.0.0.1:7890" } });
    expect(resolved.source).toBe("direct");
    expect(resolved.config).toEqual({ mode: "direct" });
  });

  it("跟随系统档让环境变量接管，并合并 NO_PROXY", () => {
    const resolved = resolveProxy({
      prefs: { mode: "system" },
      env: { HTTPS_PROXY: "127.0.0.1:7890", NO_PROXY: "localhost,.corp.example" },
    });
    expect(resolved.source).toBe("env");
    expect(resolved.display).toBe("http://127.0.0.1:7890");
    expect(resolved.config.proxyBypassRules).toBe("<local>,127.0.0.1,localhost,.corp.example");
  });

  it("NO_PROXY=* 表示全部绕过", () => {
    const resolved = resolveProxy({ prefs: { mode: "system" }, env: { HTTPS_PROXY: "http://a:1", NO_PROXY: "*" } });
    expect(resolved.source).toBe("env");
    expect(resolved.config).toEqual({ mode: "direct" });
  });

  it("手动地址坏了就退回系统代理，并留下标记", () => {
    const resolved = resolveProxy({ prefs: { mode: "manual", url: "127.0.0.1:7890" }, env: {} });
    expect(resolved.source).toBe("system");
    expect(resolved.config).toEqual({ mode: "system" });
    expect(resolved.invalidManualUrl).toBe(true);
  });
});

describe("错误分类", () => {
  it("认出代理、认证、DNS、超时与证书", () => {
    expect(classifyNetworkError(new Error("net::ERR_PROXY_CONNECTION_FAILED"))).toBe("proxy");
    expect(classifyNetworkError(new Error("net::ERR_TUNNEL_CONNECTION_FAILED"))).toBe("proxy");
    expect(classifyNetworkError(new Error("net::ERR_PROXY_AUTH_REQUESTED"))).toBe("auth");
    expect(classifyNetworkError(new Error("net::ERR_NAME_NOT_RESOLVED"))).toBe("dns");
    expect(classifyNetworkError(new Error("TimeoutError: The operation was aborted"))).toBe("timeout");
    expect(classifyNetworkError(new Error("net::ERR_CERT_AUTHORITY_INVALID"))).toBe("tls");
    expect(classifyNetworkError(new Error("boom"))).toBe("other");
  });

  it("顺着 cause 链找原因", () => {
    const error = new Error("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND github.com") });
    expect(errorChainText(error)).toContain("ENOTFOUND");
    expect(classifyNetworkError(error)).toBe("dns");
  });

  it("只有自配代理（非跟随系统）才提示去改网络设置", () => {
    expect(proxyHintOf("proxy", "manual")).toBe(true);
    expect(proxyHintOf("auth", "env")).toBe(true);
    expect(proxyHintOf("proxy", "system")).toBe(false);
    expect(proxyHintOf("dns", "manual")).toBe(false);
  });
});

describe("偏好清洗", () => {
  it("坏值回落到跟随系统", () => {
    expect(normalizeStoredNetwork(null)).toEqual({ mode: "system" });
    expect(normalizeStoredNetwork({ mode: "bogus", url: "  ", bypass: "x" })).toEqual({ mode: "system" });
  });

  it("保留合法字段并夹长度", () => {
    const next = normalizeStoredNetwork({
      mode: "manual",
      url: " http://127.0.0.1:7890 ",
      bypass: ["*.corp.example", ""],
      username: " alice ",
      password: "abc",
    });
    expect(next).toEqual({
      mode: "manual",
      url: "http://127.0.0.1:7890",
      bypass: ["*.corp.example"],
      username: "alice",
      password: "abc",
    });
  });
});

describe("重定向策略", () => {
  const url = (value: string): URL => new URL(value);

  it("https 不许降到 http（被中间人接管的代理下这层才有意义）", () => {
    expect(isAcceptableRedirect(url("https://a.example/x"), url("http://a.example/y"))).toBe(false);
    expect(isAcceptableRedirect(url("https://a.example/x"), url("ftp://a.example/y"))).toBe(false);
  });

  it("同级或升级都允许", () => {
    expect(isAcceptableRedirect(url("https://a.example/x"), url("https://b.example/y"))).toBe(true);
    expect(isAcceptableRedirect(url("http://a.example/x"), url("http://b.example/y"))).toBe(true);
    expect(isAcceptableRedirect(url("http://a.example/x"), url("https://b.example/y"))).toBe(true);
  });
});
