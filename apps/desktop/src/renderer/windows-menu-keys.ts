/** Windows 原生菜单栏移除后，由渲染层根组件统一接住的菜单加速键。 */
import type { AppMenuAction } from "../shared/ipc";

export interface MenuKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function windowsMenuKeyAction(event: MenuKeyEventLike, platform: string): AppMenuAction | null {
  if (platform === "darwin") return null;
  const mod = event.ctrlKey || event.metaKey;
  if (!mod && !event.altKey && !event.shiftKey && event.key === "F11") {
    return { kind: "toggleFullscreen" };
  }
  if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "w") {
    return { kind: "closeWindow" };
  }
  if (mod && !event.shiftKey && !event.altKey && event.key === ",") {
    return { kind: "command", id: "app.settings" };
  }
  return null;
}
