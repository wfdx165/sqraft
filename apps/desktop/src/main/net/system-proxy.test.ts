import { describe, expect, it } from "vitest";
import { parseRegQuery, parseScutilProxy } from "./system-proxy";

describe("macOS 系统代理（scutil --proxy）", () => {
  it("识别 HTTP 代理", () => {
    const text = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
  SOCKSEnable : 0
  ProxyAutoDiscoveryEnable : 0
}`;
    expect(parseScutilProxy(text)).toEqual({ status: "set", url: "http://127.0.0.1:7890", pacUrl: null });
  });

  it("有 PAC 时优先报脚本", () => {
    const text = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  ProxyAutoConfigEnable : 1
  ProxyAutoConfigURLString : http://corp.example/proxy.pac
}`;
    expect(parseScutilProxy(text)).toEqual({
      status: "pac",
      url: null,
      pacUrl: "http://corp.example/proxy.pac",
    });
  });

  it("只有自动检测时报 auto，没配报 none", () => {
    expect(parseScutilProxy("ProxyAutoDiscoveryEnable : 1\n")).toEqual({ status: "auto", url: null, pacUrl: null });
    expect(parseScutilProxy("HTTPEnable : 0\n")).toEqual({ status: "none", url: null, pacUrl: null });
  });
});

describe("Windows 系统代理（reg query）", () => {
  const header = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\n";

  it("ProxyEnable=1 时读 ProxyServer", () => {
    const text = `${header}    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7890\n`;
    expect(parseRegQuery(text)).toEqual({ status: "set", url: "http://127.0.0.1:7890", pacUrl: null });
  });

  it("分协议写法取 https / http", () => {
    const text = `${header}    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891\n`;
    expect(parseRegQuery(text)).toEqual({ status: "set", url: "http://127.0.0.1:7891", pacUrl: null });
  });

  it("AutoConfigURL 视为 PAC", () => {
    const text = `${header}    AutoConfigURL    REG_SZ    http://corp.example/proxy.pac\n`;
    expect(parseRegQuery(text)).toEqual({ status: "pac", url: null, pacUrl: "http://corp.example/proxy.pac" });
  });

  it("关掉代理时报 none，读不出来时给 unknown", () => {
    expect(parseRegQuery(`${header}    ProxyEnable    REG_DWORD    0x0\n`)).toEqual({
      status: "none",
      url: null,
      pacUrl: null,
    });
    const broken = `${header}    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    not a proxy\n`;
    expect(parseRegQuery(broken)).toEqual({ status: "unknown", url: null, pacUrl: null });
  });
});
