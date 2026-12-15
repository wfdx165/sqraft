import { createApp } from "vue";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles/theme.css";
import App from "./App.vue";
import { installRendererErrorLog } from "./log";
import { applyLanguageState, applyResolvedLocale } from "./i18n";
import { applyAccountSnapshot } from "./account";
import { resolveLocale } from "../shared/i18n";

installRendererErrorLog();

async function boot(): Promise<void> {
  try {
    const info = await window.sqraft.app.info();
    applyLanguageState({ language: info.language, locale: info.locale });
  } catch {
    // 拿不到主进程信息时按系统语言兜底，至少不把中文塞给英文用户
    applyResolvedLocale(resolveLocale("auto", navigator.language));
  }
  try {
    applyAccountSnapshot(await window.sqraft.account.state());
  } catch {
    // 账号状态拿不到时先按未登录渲染；App 挂载后会再订阅一次
  }
  window.sqraft.app.onLanguageChange((next) => applyResolvedLocale(next));
  createApp(App).mount("#app");
}

void boot();
