import { describe, expect, it, vi } from "vitest";
import { createWindowsInstallFlow, type BeforeQuitLike } from "./windows-install";

function quitEvent(blocked = false): BeforeQuitLike & { prevented: boolean } {
  return {
    defaultPrevented: blocked,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

function setup() {
  const open = vi.fn(async (_path: string) => "");
  const quit = vi.fn();
  const onOpening = vi.fn();
  const onOpened = vi.fn();
  const onFailed = vi.fn();
  const flow = createWindowsInstallFlow({
    readyVersion: () => "0.2.0",
    installerPath: (version) => `C:\\updates\\Sqraft-${version}.exe`,
    open,
    quit,
    onOpening,
    onOpened,
    onFailed,
  });
  return { flow, open, quit, onOpening, onOpened, onFailed };
}

describe("Windows 可选安装器流程", () => {
  it("普通退出不打开安装器", () => {
    const { flow, open } = setup();
    const event = quitEvent();
    flow.beforeQuit(event);
    expect(event.prevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("点击重启：先拦退出并打开安装器，成功后再退出", async () => {
    const { flow, open, quit, onOpening, onOpened } = setup();
    flow.request();
    const first = quitEvent();
    flow.beforeQuit(first);
    expect(first.prevented).toBe(true);
    expect(open).toHaveBeenCalledWith("C:\\updates\\Sqraft-0.2.0.exe");
    expect(onOpening).toHaveBeenCalled();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(onOpened).toHaveBeenCalled();
    // 成功后的第二次 before-quit 必须放行
    const second = quitEvent();
    flow.beforeQuit(second);
    expect(second.prevented).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("打开失败：不退出、清掉请求并提示，后续普通退出不再重试", async () => {
    const { flow, open, quit, onFailed } = setup();
    open.mockResolvedValueOnce("execution blocked");
    flow.request();
    const event = quitEvent();
    flow.beforeQuit(event);
    await vi.waitFor(() => expect(onFailed).toHaveBeenCalledWith("0.2.0", "C:\\updates\\Sqraft-0.2.0.exe", "execution blocked"));
    expect(quit).not.toHaveBeenCalled();
    const next = quitEvent();
    flow.beforeQuit(next);
    expect(next.prevented).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("打开 Promise 拒绝也算失败", async () => {
    const { flow, open, quit, onFailed } = setup();
    open.mockRejectedValueOnce(new Error("boom"));
    flow.request();
    const event = quitEvent();
    flow.beforeQuit(event);
    await vi.waitFor(() => expect(onFailed).toHaveBeenCalledWith("0.2.0", "C:\\updates\\Sqraft-0.2.0.exe", "boom"));
    expect(quit).not.toHaveBeenCalled();
  });

  it("关闭守卫先拦下时不打开；用户确认后再次退出才打开", async () => {
    const { flow, open, quit } = setup();
    flow.request();
    const blocked = quitEvent(true);
    flow.beforeQuit(blocked);
    expect(blocked.prevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
    // 用户确认关闭后 app.quit() 再次触发 before-quit，此时守卫已放行
    const allowed = quitEvent(false);
    flow.beforeQuit(allowed);
    expect(allowed.prevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it("用户取消退出后清掉请求，之后普通退出不打开", () => {
    const { flow, open } = setup();
    flow.request();
    flow.beforeQuit(quitEvent(true));
    flow.cancel();
    const event = quitEvent();
    flow.beforeQuit(event);
    expect(event.prevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("打开过程中再次触发退出只阻止、不重复打开", () => {
    let resolveOpen: (value: string) => void = () => {};
    const open = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const quit = vi.fn();
    const flow = createWindowsInstallFlow({
      readyVersion: () => "0.2.0",
      installerPath: (version) => `C:\\updates\\Sqraft-${version}.exe`,
      open,
      quit,
    });
    flow.request();
    flow.beforeQuit(quitEvent());
    const again = quitEvent();
    flow.beforeQuit(again);
    expect(again.prevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    resolveOpen!("");
  });

  it("未处于已就绪状态时清掉请求、不打开", () => {
    const open = vi.fn(async () => "");
    const flow = createWindowsInstallFlow({
      readyVersion: () => null,
      installerPath: (version) => version,
      open,
      quit: vi.fn(),
    });
    flow.request();
    const first = quitEvent();
    flow.beforeQuit(first);
    expect(first.prevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
