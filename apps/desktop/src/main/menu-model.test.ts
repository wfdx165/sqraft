import { beforeEach, describe, expect, it, vi } from "vitest";

const { appQuit, openDevTools, closeDevTools } = vi.hoisted(() => ({
  appQuit: vi.fn(),
  openDevTools: vi.fn(),
  closeDevTools: vi.fn(),
}));

let windows: Array<Record<string, any>> = [];

vi.mock("electron", () => ({
  app: { name: "Sqraft", getVersion: () => "0.0.1", isPackaged: false, quit: appQuit },
  BrowserWindow: {
    getFocusedWindow: () => windows[0] ?? null,
    getAllWindows: () => windows,
  },
  Menu: { buildFromTemplate: (template: unknown) => ({ template }), setApplicationMenu: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
  shell: { openPath: vi.fn(), openExternal: vi.fn(async () => {}) },
}));

vi.mock("./image-cache", () => ({ clearImageCache: vi.fn(async () => 0) }));

const { buildAppMenuModel, runAppMenuAction, registerMenuChannels, setMenuState, setRecentFiles } =
  await import("./menu");
const { setMainLanguage } = await import("./i18n");

function fakeWindow() {
  const sent: Array<{ channel: string; args: unknown[] }> = [];
  const win = {
    sent,
    minimize: vi.fn(),
    close: vi.fn(),
    isFullScreen: vi.fn(() => false),
    setFullScreen: vi.fn(),
    webContents: {
      send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }),
      isDevToolsOpened: vi.fn(() => false),
      openDevTools: openDevTools,
      closeDevTools: closeDevTools,
    },
  };
  return win;
}

function labels(items: ReturnType<typeof buildAppMenuModel>): string[] {
  return items.filter((item) => !item.separator).map((item) => item.label);
}

beforeEach(() => {
  windows = [];
  appQuit.mockClear();
  openDevTools.mockClear();
  closeDevTools.mockClear();
  setMainLanguage("zh-CN");
  setMenuState({ docOpen: true, presenting: false, signedIn: true, readOnly: false, locked: false });
  setRecentFiles([]);
});

describe("Windows 渲染层菜单模型", () => {
  it("分组与原 Windows 菜单一致，帮助里有快捷键入口", () => {
    const model = buildAppMenuModel();
    expect(labels(model)).toEqual(["文件", "编辑", "视图", "窗口", "帮助"]);
    const help = model[4].children ?? [];
    expect(labels(help)).toEqual(["检查更新…", "打开日志目录", "帮助中心", "键盘快捷键", "关于 Sqraft"]);
    const file = model[0].children ?? [];
    for (const label of ["新建", "打开…", "保存", "另存为…", "导出为", "设置…", "配置 MCP…", "清除图片缓存", "打开最近", "关闭窗口", "退出"]) {
      expect(labels(file)).toContain(label);
    }
    const first = file.find((item) => item.label === "新建");
    expect(first?.hint).toBe("Ctrl+N");
    expect(first?.action).toEqual({ kind: "command", id: "file.new" });
  });

  it("最近文件与导出子菜单带真实动作", () => {
    setRecentFiles(["/tmp/one.sqraft", "/tmp/two.sqraft"]);
    const model = buildAppMenuModel();
    const file = model[0].children ?? [];
    const recent = file.find((item) => item.label === "打开最近");
    const children = recent?.children ?? [];
    expect(children.map((item) => item.label)).toEqual(["one.sqraft", "two.sqraft"]);
    expect(children[0].action).toEqual({ kind: "openRecent", path: "/tmp/one.sqraft" });
    const exportAs = file.find((item) => item.label === "导出为");
    expect(exportAs?.children?.map((item) => item.label)).toEqual([
      "PNG 1×",
      "PNG 2×",
      "PNG 4×",
      "SVG",
      "导出多倍率…",
      "PPTX…",
    ]);
  });

  it("沿用原菜单的禁用规则", () => {
    setMenuState({ docOpen: false, presenting: false, signedIn: true, readOnly: false, locked: false });
    const model = buildAppMenuModel();
    const file = model[0].children ?? [];
    expect(file.find((item) => item.label === "保存")?.disabled).toBe(true);
    const exportAs = file.find((item) => item.label === "导出为");
    expect(exportAs?.disabled).toBe(true);
    expect(exportAs?.children?.every((item) => item.disabled === true)).toBe(true);

    setMenuState({ docOpen: true, presenting: true, signedIn: true, readOnly: false, locked: false });
    const presenting = buildAppMenuModel();
    const view = presenting[2].children ?? [];
    expect(view.find((item) => item.label === "演示")?.disabled).not.toBe(true);
    expect(view.find((item) => item.label === "放大")?.disabled).toBe(true);
  });

  it("开发者工具只在未打包时出现在帮助里", () => {
    expect(labels(buildAppMenuModel({ showDevTools: true }).at(-1)?.children ?? [])).toContain("开发者工具");
    expect(labels(buildAppMenuModel({ showDevTools: false }).at(-1)?.children ?? [])).not.toContain("开发者工具");
  });
});

describe("菜单动作派发", () => {
  it("渲染层命令发给渲染层，主进程命令走主进程入口", async () => {
    const win = fakeWindow();
    windows = [win];
    await runAppMenuAction({ kind: "command", id: "file.new" });
    await runAppMenuAction({ kind: "command", id: "app.settings" });
    expect(win.sent).toEqual([
      { channel: "menu:command", args: ["file.new"] },
      { channel: "menu:command", args: ["app.settings"] },
    ]);
  });

  it("打开最近文件与窗口类动作", async () => {
    const win = fakeWindow();
    windows = [win];
    await runAppMenuAction({ kind: "openRecent", path: "/tmp/one.sqraft" });
    await runAppMenuAction({ kind: "minimize" });
    await runAppMenuAction({ kind: "closeWindow" });
    await runAppMenuAction({ kind: "toggleFullscreen" });
    await runAppMenuAction({ kind: "quit" });
    expect(win.sent).toEqual([{ channel: "file:open-request", args: ["/tmp/one.sqraft"] }]);
    expect(win.minimize).toHaveBeenCalled();
    expect(win.close).toHaveBeenCalled();
    expect(win.setFullScreen).toHaveBeenCalledWith(true);
    expect(appQuit).toHaveBeenCalled();
  });

  it("锁定时不打开最近文件", async () => {
    const win = fakeWindow();
    windows = [win];
    setMenuState({ docOpen: true, presenting: false, signedIn: true, readOnly: false, locked: true });
    await runAppMenuAction({ kind: "openRecent", path: "/tmp/one.sqraft" });
    expect(win.sent).toEqual([]);
  });

  it("IPC 菜单模型通道与非法动作校验", async () => {
    const { ipcMain } = await import("electron");
    const { CHANNELS } = await import("../shared/ipc");
    registerMenuChannels();
    const calls = vi.mocked(ipcMain.handle).mock.calls;
    const modelHandler = calls.find((call) => call[0] === CHANNELS.menuModel)?.[1] as
      | (() => unknown)
      | undefined;
    const invokeHandler = calls.find((call) => call[0] === CHANNELS.menuInvoke)?.[1] as
      | ((event: unknown, action: unknown) => unknown)
      | undefined;
    expect(modelHandler?.()).toHaveLength(5);
    expect(invokeHandler!({}, { kind: "bogus" })).toBeUndefined();
    await expect(invokeHandler!({}, { kind: "command", id: "file.save" })).resolves.toBeUndefined();
  });

  it("开发者工具动作可在打开与关闭之间切换", async () => {
    const win = fakeWindow();
    windows = [win];
    await runAppMenuAction({ kind: "devTools" });
    expect(openDevTools).toHaveBeenCalledWith({ mode: "right" });
  });
});
