<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch, watchEffect, computed } from "vue";
import TopBar from "./components/TopBar.vue";
import AccountGate from "./components/AccountGate.vue";
import AccountBanner from "./components/AccountBanner.vue";
import ToolRail from "./components/ToolRail.vue";
import PagesPanel from "./components/PagesPanel.vue";
import IconPanel from "./components/IconPanel.vue";
import InspectorPanel from "./components/InspectorPanel.vue";
import CanvasView from "./components/CanvasView.vue";
import DesignSystemPanel from "./components/DesignSystemPanel.vue";
import ComponentsPanel from "./components/ComponentsPanel.vue";
import WelcomeView from "./components/WelcomeView.vue";
import ConnectionStatus from "./components/ConnectionStatus.vue";
import ExternalChangeBanner from "./components/ExternalChangeBanner.vue";
import UpdateBanner from "./components/UpdateBanner.vue";
import AboutPanel from "./components/AboutPanel.vue";
import SettingsHost from "./components/SettingsHost.vue";
import ExportMatrixDialog from "./components/ExportMatrixDialog.vue";
import PptxExportDialog from "./components/PptxExportDialog.vue";
import Presenter from "./components/Presenter.vue";
import ContextMenu from "./components/ContextMenu.vue";
import Toast from "./components/Toast.vue";
import TokenPicker from "./components/TokenPicker.vue";
import ShortcutsOverlay from "./components/ShortcutsOverlay.vue";
import { activateTab, docStore, exportMatrixUi, exportPptxUi, hooks, ui } from "./store";
import AgentPanel from "./components/AgentPanel.vue";
import {
  ensureConversation,
  installAgent,
  syncAgentSettings,
  toggleAgentPanelAction,
} from "./agent";
import { clearAgentUnread } from "./agent-notify";
import { accountGate, accountLocked, accountReadOnly, accountSignedIn, accountUi, installAccount, installAccountTransitions } from "./account";
import type { AccountEndReason } from "../shared/ipc";
import { showToast } from "./toast";
import { bindingRev, installShortcuts, keyOf, registerShortcuts, runAction, type ActionId } from "./shortcuts";
import { docTabs, findTab } from "./sessions";
import { openSettings, settingsUi } from "./settings";
import {
  closeAllDocuments,
  closeDocument,
  installFileSession,
  newDocument,
  openDocument,
  saveAllDocuments,
  saveDocument,
  saveDocumentAs,
  syncTitle,
} from "./file-session";
import { installMcpHost } from "./mcp-host";
import { loadAgentCursorPref } from "./agent-cursor-pref";
import { aboutUi } from "./canvas-cover";
import { installMcpClientsSync } from "./mcp-clients";
import { paletteUi, togglePalette } from "./palette";
import { openExample } from "./examples";
import CommandPalette from "./components/CommandPalette.vue";
import { pasteFromClipboard } from "./paste";
import { copySelectionAction, cutSelectionAction } from "./canvas/node-clipboard";
import { checkForUpdates, installUpdates } from "./update";
import { locale, t } from "./i18n";
import { togglePresenter } from "./presenter";
import { menuStateOf } from "./menu-state";
import { windowsMenuKeyAction } from "./windows-menu-keys";
import {
  panelWidths,
  persistPanelWidths,
  setAgentPanelOpen,
  setPanelWidth,
  togglePanel,
  togglePanels,
  type PanelSide,
} from "./focus";

/** 导出也受只读约束：PRD 明确只读时不可导出。 */
function exportSelection(kind: "png" | "svg", scale: number): void {
  if (!accountSignedIn.value) {
    showToast(t("account.toast.loginRequired"));
    return;
  }
  if (accountReadOnly.value) {
    showToast(t("account.toast.readOnly"));
    return;
  }
  hooks.exportSelectionAs(kind, scale);
}

/** 菜单里出现的动作：键位同步给主进程，点击回送到渲染层同一个执行器。 */
const MENU_ACTIONS: ActionId[] = [
  "file.new",
  "file.open",
  "file.save",
  "file.saveAs",
  "file.exportPng1",
  "file.exportPng2",
  "file.exportPng4",
  "file.exportSvg",
  "file.exportMatrix",
  "file.exportPptx",
  "file.closeDoc",
  "file.reopenTab",
  "edit.copy",
  "edit.cut",
  "edit.undo",
  "edit.paste",
  "edit.redo",
  "view.zoomIn",
  "view.zoomOut",
  "view.zoomReset",
  "view.fit",
  "view.fitAll",
  "view.toggleGrid",
  "view.toggleSnap",
  "view.toggleGuides",
  "view.panels",
  "view.panelsLeft",
  "view.panelsRight",
  "view.agent",
  "view.toggleTheme",
  "view.present",
];

const platform = window.sqraft.platform;

/* ---------- 面板宽度与折叠 ---------- */
/** 工具竖条用的偏移：面板宽度 + 14px 边距；收起时为 0（竖条落到 12px） */
const appStyle = computed(() => ({
  "--left-w": `${ui.panels.left ? panelWidths.left + 14 : 0}px`,
  "--right-w": `${ui.panels.right ? panelWidths.right + 14 : 0}px`,
}));
const leftHandleStyle = computed(() => ({ left: `${14 + panelWidths.left - 3}px` }));
const rightHandleStyle = computed(() => ({ right: `${14 + panelWidths.right - 3}px` }));

/* ---------- 面板宽度 ---------- */
let resizing: { side: PanelSide; startX: number; startWidth: number } | null = null;

function onResizeMove(e: PointerEvent): void {
  if (!resizing) return;
  const delta = resizing.side === "left" ? e.clientX - resizing.startX : resizing.startX - e.clientX;
  setPanelWidth(resizing.side, resizing.startWidth + delta);
}

function endResize(): void {
  if (!resizing) return;
  resizing = null;
  window.removeEventListener("pointermove", onResizeMove);
  persistPanelWidths();
}

/** 拖动面板边缘：实时改宽度，松手才落 localStorage。 */
function startResize(side: PanelSide, e: PointerEvent): void {
  e.preventDefault();
  resizing = { side, startX: e.clientX, startWidth: panelWidths[side] };
  window.addEventListener("pointermove", onResizeMove);
  window.addEventListener("pointerup", endResize, { once: true });
}

/**
 * 菜单的可点状态：没有文档时大部分动作无处落地，演示中渲染层会丢弃所有动作。
 * 主进程按这份状态置灰，避免"点下去什么都不发生"。
 */
watch(
  () =>
    [
      ui.docOpen,
      ui.presenter,
      accountUi.view.signedIn,
      accountUi.view.readOnly,
      accountLocked.value,
    ] as const,
  ([docOpen, presenter, signedIn, readOnly, locked]) =>
    window.sqraft.menu.setState(menuStateOf(docOpen, presenter, signedIn, readOnly, locked)),
  { immediate: true },
);

/** 切换语言后窗口标题里的「未命名 / Untitled」也要跟着变；画布标签字体也随语言换栈。 */
watch(locale, () => {
  if (ui.docOpen) syncTitle();
  hooks.requestRedraw();
});

/** 设置与「关于」都是模态：设置打开时收起关于，避免 Esc 一次关两层。 */
watch(
  () => settingsUi.open,
  (open) => {
    if (open) aboutUi.open = false;
  },
);

let uninstall = () => {};
let uninstallMenu = () => {};
let uninstallDoc = () => {};
let uninstallClientsSync = () => {};
let uninstallAccount = () => {};
let uninstallAccountTransitions = () => {};
let uninstallAgent = () => {};
let uninstallAgentNotify = () => {};

/** 主进程要切换账号状态：先保存 / 关闭文档；返回 false 表示用户取消。 */
async function handleAccountEnd(_reason: AccountEndReason): Promise<boolean> {
  // 被踢下线 / 停用 / 手动登出都先静默保存已命名文档；
  // 只有未命名或保存失败才弹窗，取消则中止退出，不丢数据。
  if (!(await saveAllDocuments())) return false;
  return closeAllDocuments();
}

/** Windows 原生菜单栏移除后，原菜单加速键由根组件统一接住（登录门也生效）。 */
function onWindowsMenuKey(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const action = windowsMenuKeyAction(e, window.sqraft.platform);
  if (!action) return;
  e.preventDefault();
  void window.sqraft.menu.invoke(action);
}

onMounted(() => {
  window.addEventListener("keydown", onWindowsMenuKey);
  uninstall = installShortcuts();
  installFileSession();
  installMcpHost();
  uninstallAgent = installAgent();
  uninstallAgentNotify = window.sqraft.app.onAgentNotificationClick((tabId) => {
    if (!findTab(tabId)) return;
    activateTab(tabId);
    setAgentPanelOpen(true);
    ensureConversation(tabId);
    clearAgentUnread(tabId);
    void syncAgentSettings();
  });
  void syncAgentSettings();
  void loadAgentCursorPref();
  uninstallClientsSync = installMcpClientsSync();
  uninstallAccount = installAccount();
  uninstallAccountTransitions = installAccountTransitions(handleAccountEnd);
  installUpdates();
  uninstallMenu = window.sqraft.menu.onCommand((action) => {
    // 导出对话框是模态：打开期间不让菜单动作切文档 / 改稿
    if (exportMatrixUi.open || exportPptxUi.open) return;
    if (action === "app.mcpSetup") {
      openSettings("mcp");
      return;
    }
    if (action === "app.shortcuts") {
      openSettings("shortcuts");
      return;
    }
    if (action === "app.about") {
      aboutUi.open = true;
      return;
    }
    if (action === "app.settings") {
      openSettings();
      return;
    }
    if (action === "app.checkUpdates") {
      // 菜单入口 = 手动检查：结果落在关于面板里（失败原因同时 toast 一次）
      aboutUi.open = true;
      void checkForUpdates(true);
      return;
    }
    runAction(action as ActionId);
  });
  // 文档级动作放在根组件：欢迎页没有工具栏，也要能 ⌘N / ⌘W
  uninstallDoc = registerShortcuts({
    "file.new": () => void newDocument(),
    "file.open": () => void openDocument(),
    "file.save": () => void saveDocument("action"),
    "file.saveAs": () => void saveDocumentAs("action"),
    "file.closeDoc": () => {
      // Home 上 ⌘W 等于关窗（macOS 惯例）；关闭仍走 CloseGuard 的未保存检查
      if (!ui.docOpen) {
        window.sqraft.app.closeWindow();
        return;
      }
      void closeDocument();
    },
    "edit.paste": () => void pasteFromClipboard(),
    // 复制/剪切/全选放在根组件：欢迎页也要能复制文本（画布不在时走原生）
    "edit.copy": () => void copySelectionAction(),
    "edit.cut": () => void cutSelectionAction(),
    "file.exportPng1": () => exportSelection("png", 1),
    "file.exportPng2": () => exportSelection("png", 2),
    "file.exportPng4": () => exportSelection("png", 4),
    "file.exportSvg": () => exportSelection("svg", 1),
    "file.exportMatrix": () => {
      if (!accountSignedIn.value) {
        showToast(t("account.toast.loginRequired"));
        return;
      }
      if (accountReadOnly.value) {
        showToast(t("account.toast.readOnly"));
        return;
      }
      exportMatrixUi.open = true;
    },
    "file.exportPptx": () => {
      if (!accountSignedIn.value) {
        showToast(t("account.toast.loginRequired"));
        return;
      }
      if (accountReadOnly.value) {
        showToast(t("account.toast.readOnly"));
        return;
      }
      exportPptxUi.open = true;
    },
    "view.present": () => togglePresenter(),
    "view.panels": () => {
      // Home 上没有面板：按钮已禁用，键位也走同一道闸门
      if (ui.docOpen) togglePanels();
    },
    "view.panelsLeft": () => {
      if (ui.docOpen) togglePanel("left");
    },
    "view.panelsRight": () => {
      if (ui.docOpen) togglePanel("right");
    },
    "view.agent": () => {
      if (ui.docOpen) toggleAgentPanelAction();
    },
    "view.toggleTheme": () => {
      if (!ui.docOpen) return;
      // 预览只在"与文档默认不同"时存在；切回默认就清掉，回到跟随文档
      const next = ui.theme === "dark" ? "light" : "dark";
      ui.previewTheme = next === (docStore.doc.defaultTheme ?? "light") ? null : next;
    },
    "palette.open": () => togglePalette(),
    "file.exampleLogin": () => void openExample("login"),
    "file.exampleCards": () => void openExample("cards"),
    "file.exampleUmbra": () => void openExample("umbra"),
    "edit.selectAll": () => {
      const el = document.activeElement as HTMLElement | null;
      const editing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (editing) document.execCommand("selectAll");
      else hooks.selectAllLayers();
    },
  });
});
onBeforeUnmount(() => {
  window.removeEventListener("pointermove", onResizeMove);
  window.removeEventListener("keydown", onWindowsMenuKey);
  uninstall();
  uninstallMenu();
  uninstallDoc();
  uninstallClientsSync();
  uninstallAccount();
  uninstallAccountTransitions();
  uninstallAgent();
  uninstallAgentNotify();
});

/** 进入只读时：脏文档允许一次「保存并关闭」，之后可以只读打开。 */
watch(
  () => accountUi.view.readOnly,
  async (next, previous) => {
    if (!next || previous) return;
    if (!docTabs().some((tab) => tab.store.isDirty)) return;
    if (!(await saveAllDocuments())) return;
    await closeAllDocuments();
  },
);

watchEffect(() => {
  // 读取 version 以跟踪改键；keyOf 本身依赖响应式 overrides
  void bindingRev.value;
  const map: Record<string, string> = {};
  for (const id of MENU_ACTIONS) map[id] = keyOf(id);
  window.sqraft.menu.setBindings(map);
});
</script>

<template>
  <div class="app" :data-platform="platform" :style="appStyle">
    <AccountGate v-if="accountGate" />
    <template v-else>
    <TopBar @about="aboutUi.open = true" />
    <div class="workspace">
      <template v-if="ui.docOpen">
        <CanvasView />
        <ToolRail />
        <aside v-show="ui.panels.left" class="float left glass rise-in" :style="{ width: `${panelWidths.left}px`, animationDelay: '40ms' }">
          <div class="tabs">
            <button :class="{ on: ui.tab === 'pages' }" @click="ui.tab = 'pages'"><span>{{ t("panel.pages") }}</span></button>
            <button :class="{ on: ui.tab === 'components' }" @click="ui.tab = 'components'"><span>{{ t("panel.components") }}</span></button>
            <button :class="{ on: ui.tab === 'tokens' }" @click="ui.tab = 'tokens'"><span>{{ t("panel.designSystem") }}</span></button>
            <button :class="{ on: ui.tab === 'icons' }" @click="ui.tab = 'icons'"><span>{{ t("panel.icons") }}</span></button>
          </div>
          <div class="tab-body">
            <PagesPanel v-show="ui.tab === 'pages'" />
            <ComponentsPanel v-show="ui.tab === 'components'" />
            <DesignSystemPanel v-show="ui.tab === 'tokens'" />
            <IconPanel v-show="ui.tab === 'icons'" />
          </div>
        </aside>
        <div
          v-show="ui.panels.left"
          class="resizer"
          :style="leftHandleStyle"
          @pointerdown="startResize('left', $event)"
        />
        <aside v-show="ui.panels.right" class="float right glass rise-in" :style="{ width: `${panelWidths.right}px`, animationDelay: '80ms' }">
          <InspectorPanel />
        </aside>
        <div
          v-show="ui.panels.right"
          class="resizer"
          :style="rightHandleStyle"
          @pointerdown="startResize('right', $event)"
        />
        <AgentPanel v-show="ui.panels.agent && !ui.presenter" />
      </template>
      <WelcomeView v-else @open-mcp-setup="openSettings('mcp')" />
      <ConnectionStatus v-if="ui.docOpen" />
      <!-- 顶部提示栈：更新横幅与外部改动横幅上下排开，不互相遮挡 -->
      <div class="notices" :class="{ 'over-canvas': ui.docOpen }">
        <AccountBanner />
        <UpdateBanner />
        <ExternalChangeBanner v-if="ui.docOpen" />
      </div>
    </div>
    <Presenter v-if="ui.docOpen && ui.presenter" />
    </template>

    <CommandPalette v-if="paletteUi.open" />
    <AboutPanel v-if="aboutUi.open" @close="aboutUi.open = false" />
    <ExportMatrixDialog v-if="exportMatrixUi.open" @close="exportMatrixUi.open = false" />
    <PptxExportDialog v-if="exportPptxUi.open" @close="exportPptxUi.open = false" />
    <SettingsHost v-if="settingsUi.open" />
    <Toast />
    <TokenPicker />
    <ShortcutsOverlay />
    <ContextMenu />
  </div>
</template>

<style scoped>
.app {
  /* 左右面板常驻：面板 300/276 + 边距，工具栏的居中公式按这两个变量算 */
  --left-w: 314px;
  --right-w: 290px;
  position: relative;
  height: 100%;
  overflow: hidden;
  background:
    radial-gradient(900px 480px at 18% -10%, var(--bg-glow), transparent 60%),
    radial-gradient(700px 420px at 92% 108%, rgba(99, 102, 241, 0.05), transparent 60%),
    var(--bg);
}

.float {
  position: absolute;
  z-index: 10;
}

/* 顶部模块固定 34px：画布、面板、欢迎页都在它下面的一块区域里 */
.workspace {
  position: absolute;
  inset: 34px 0 0 0;
}

/* 顶部提示栈：只截获子元素上的点击，空白处仍可操作画布 */
.notices {
  position: absolute;
  top: 12px;
  left: 0;
  right: 0;
  z-index: 14;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 0 24px;
  pointer-events: none;
}

.notices > * {
  pointer-events: auto;
}

/* 文档打开时收在左右面板之间：窄窗口也不压住面板 tab；面板收起时变量为 0，自动回到全宽 */
.notices.over-canvas {
  left: var(--left-w);
  right: var(--right-w);
  padding: 0 12px;
}

.left {
  top: 14px;
  bottom: 14px;
  left: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 面板边缘的 6px 热区：拖动改宽度 */
.resizer {
  position: absolute;
  top: 14px;
  bottom: 14px;
  width: 6px;
  z-index: 12;
  cursor: col-resize;
  border-radius: 3px;
  transition: background var(--dur-fast) var(--ease);
}

.resizer:hover {
  background: var(--accent-soft);
}

.tabs {
  display: flex;
  gap: 2px;
  margin: 10px 10px 0;
  padding: 2px;
  background: var(--tint-4);
  border: 1px solid var(--hairline);
  border-radius: var(--radius-pill);
}

.tabs button {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: none;
  background: transparent;
  color: var(--text-dim);
  border-radius: var(--radius-pill);
  padding: 4px 6px;
  font-size: 11.5px;
  font-family: inherit;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.tabs button > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tabs button:hover {
  color: var(--text);
}

.tabs button.on {
  background: var(--glass-strong);
  color: var(--text);
  box-shadow: inset 0 0 0 1px var(--hairline-strong);
}

.tabs kbd {
  font-family: var(--mono);
  font-size: 9px;
  color: var(--text-faint);
  border: 1px solid var(--hairline);
  border-radius: 4px;
  padding: 0 3px;
}

.tab-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tab-body > * {
  flex: 1;
  min-height: 0;
}

.right {
  top: 14px;
  bottom: 14px;
  right: 14px;
  overflow: auto;
}
</style>
