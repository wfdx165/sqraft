/**
 * Windows 用户点「现在重启」后的安装流程状态机（不依赖 Electron，便于测试）：
 *
 * 1. 点击重启 → request() 标记；app.quit() 进入 before-quit；
 * 2. 关闭守卫先拦（有未保存改动）、自己打开安装器时也拦；
 * 3. 守卫放行后打开可见安装器：成功 → 标记已打开并再次退出；失败 → 清状态并提示，应用留在原地；
 * 4. 用户在关闭确认里点取消 → cancel() 撤销本次请求，后续普通退出不会打开安装器。
 */
export interface BeforeQuitLike {
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

export interface WindowsInstallFlowOptions {
  /** 当前是否处于「更新已就绪且可安装」状态；就绪时返回目标版本，否则 null */
  readyVersion: () => string | null;
  installerPath: (version: string) => string;
  /** 与 Electron shell.openPath 同形：空串表示成功，否则是错误说明；reject 也按失败处理 */
  open: (path: string) => Promise<string>;
  quit: () => void;
  onOpening?: (version: string, path: string) => void;
  onOpened?: (version: string, path: string) => void;
  onFailed?: (version: string, path: string, error: string) => void;
}

export interface WindowsInstallFlow {
  request(): void;
  cancel(): void;
  beforeQuit(event: BeforeQuitLike): void;
}

export function createWindowsInstallFlow(options: WindowsInstallFlowOptions): WindowsInstallFlow {
  let requested = false;
  let opening = false;
  let opened = false;

  const fail = (version: string | null, path: string, error: string): void => {
    requested = false;
    opening = false;
    if (version) options.onFailed?.(version, path, error);
  };

  return {
    request(): void {
      requested = true;
    },
    cancel(): void {
      requested = false;
    },
    beforeQuit(event: BeforeQuitLike): void {
      if (!requested) return;
      if (opened) return;
      if (opening) {
        event.preventDefault();
        return;
      }
      // 关闭守卫先拦截（有未保存改动会先询问）：不打开安装器，保留请求等用户确认
      if (event.defaultPrevented) return;
      const version = options.readyVersion();
      if (!version) {
        requested = false;
        return;
      }
      event.preventDefault();
      opening = true;
      const path = options.installerPath(version);
      options.onOpening?.(version, path);
      void options.open(path).then(
        (error) => {
          if (error) {
            fail(version, path, error);
            return;
          }
          options.onOpened?.(version, path);
          opened = true;
          opening = false;
          options.quit();
        },
        (cause: unknown) => {
          fail(version, path, cause instanceof Error ? cause.message : String(cause));
        },
      );
    },
  };
}
