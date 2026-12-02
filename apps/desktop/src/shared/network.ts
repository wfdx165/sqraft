/**
 * 网络错误文案：主进程（更新面板）与渲染层（设置 → 网络）共用同一套映射，
 * 避免两处对同一个 `kind` 给出不同说法。
 */
import type { MessageKey } from "./i18n";
import type { NetworkErrorKind } from "./ipc";

/** 错误分类对应的界面文案 key（更新面板与"测试连接"共用）。 */
export function networkErrorKey(kind: NetworkErrorKind): MessageKey {
  switch (kind) {
    case "proxy":
      return "network.error.proxy";
    case "auth":
      return "network.error.auth";
    case "dns":
      return "network.error.dns";
    case "timeout":
      return "network.error.timeout";
    case "tls":
      return "network.error.tls";
    default:
      return "network.error.other";
  }
}
