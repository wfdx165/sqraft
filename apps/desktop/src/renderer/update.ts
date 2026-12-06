/**
 * 渲染层的更新状态（纯 UI，不进文档）。
 *
 * 真源在主进程：这里只缓存一份快照给工具栏胶囊、关于面板用。
 * 不做版本比较、不发请求、不碰文件系统。
 */
import { computed, reactive } from "vue";
import type { UpdateState } from "../shared/ipc";
import { t } from "./i18n";
import { showToast } from "./toast";

export const updateUi = reactive<UpdateState>({
  phase: "idle",
  currentVersion: "",
  latestVersion: null,
  notes: null,
  publishedAt: null,
  minOS: null,
  progress: 0,
  message: null,
  readyAt: null,
  supported: false,
  autoDownload: true,
  dismissedVersion: null,
  proxyHint: false,
});

function apply(next: UpdateState): void {
  Object.assign(updateUi, next);
}

let dispose: (() => void) | null = null;

/** 挂载时订阅主进程状态；dev 热更新会重跑模块，先摘旧监听再装新的。 */
export function installUpdates(): void {
  dispose?.();
  const off = window.sqraft.update.onState(apply);
  dispose = () => {
    off();
    dispose = null;
  };
  void window.sqraft.update.state().then(apply);
}

/** 就绪：可以重启安装 */
export const updateReady = computed(() => updateUi.phase === "ready");

/** 有新版本但本平台只能手动下载（Windows） */
export const updateAvailable = computed(() => updateUi.phase === "available");

/** 新版本要求更高的 macOS：停在当前版本，不下载 */
export const updateIncompatible = computed(() => updateUi.phase === "incompatible");

/** 顶部横幅能出现的阶段：只在“现在能做点什么”时提示，下载中不打扰 */
export type UpdateBannerKind = "ready" | "available" | "incompatible";

/**
 * 横幅判定：只认可操作阶段；用户关过的同一版本不再出现，出现更新版本时重新提示。
 * 抽成纯函数便于测试；渲染层不自己比较版本号。
 */
export function bannerKindOf(
  phase: UpdateState["phase"],
  latestVersion: string | null,
  dismissedVersion: string | null,
): UpdateBannerKind | null {
  if (!latestVersion || dismissedVersion === latestVersion) return null;
  if (phase === "ready" || phase === "available" || phase === "incompatible") return phase;
  return null;
}

/** 顶部更新横幅：null = 不显示（每次启动都检查，直到安装或手动关闭） */
export const updateBanner = computed(() =>
  bannerKindOf(updateUi.phase, updateUi.latestVersion, updateUi.dismissedVersion),
);

/** 手动检查：失败原因用 toast 说一次，状态本身留在关于面板里 */
export async function checkForUpdates(manual = true): Promise<void> {
  try {
    const next = await window.sqraft.update.check(manual);
    apply(next);
    if (next.phase === "up-to-date") showToast(t("update.latest", { version: next.currentVersion }));
    if (next.phase === "incompatible") {
      showToast(t("update.incompatible", { version: next.latestVersion ?? "", os: next.minOS ?? "" }));
    }
    if (next.phase === "error" && next.message) showToast(next.message, "error");
    if (next.phase === "unsupported" || next.phase === "dev") {
      if (next.message) showToast(next.message);
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  }
}

/** 重启安装：主进程调 app.quit()，未保存文档由关闭守卫接管 */
export function restartToUpdate(): void {
  void window.sqraft.update.restart();
}

/** Windows：打开下载页手动更新（本版没有静默安装） */
export async function downloadUpdate(): Promise<void> {
  try {
    const opened = await window.sqraft.update.download();
    if (!opened) showToast(t("update.openPageFailed"), "error");
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  }
}

/** 设置 → 高级：自动下载开关。关闭后只提示新版本，下次检查生效。 */
export async function setAutoDownload(enabled: boolean): Promise<void> {
  try {
    apply(await window.sqraft.update.setAutoDownload(enabled));
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  }
}

/** 关闭顶部更新横幅：按版本记住，同一版本以后启动不再提示 */
export async function dismissUpdateBanner(): Promise<void> {
  const version = updateUi.latestVersion;
  if (!version) return;
  try {
    apply(await window.sqraft.update.dismiss(version));
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  }
}

/** 关于面板的一句话状态 */
export function updateStatusText(): string {
  switch (updateUi.phase) {
    case "dev":
      return t("update.dev");
    case "unsupported":
      return updateUi.message ?? t("update.unsupported");
    case "checking":
      return t("update.checking");
    case "downloading":
      return t("update.downloading", { percent: Math.round(updateUi.progress * 100) });
    case "ready":
      return t("update.ready", { version: updateUi.latestVersion ?? "" });
    case "available":
      return t("update.available", { version: updateUi.latestVersion ?? "" });
    case "incompatible":
      return t("update.incompatible", { version: updateUi.latestVersion ?? "", os: updateUi.minOS ?? "" });
    case "waiting":
      return t("update.waiting", { version: updateUi.latestVersion ?? "" });
    case "up-to-date":
      return t("update.upToDate");
    case "error":
      return updateUi.message ?? t("update.failed");
    default:
      return updateUi.supported ? t("update.notChecked") : (updateUi.message ?? t("update.unavailable"));
  }
}

import.meta.hot?.dispose(() => dispose?.());
