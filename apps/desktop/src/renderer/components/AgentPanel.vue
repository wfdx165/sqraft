<script setup lang="ts">
/** 左下角内置 Agent 浮动卡片：布局、头部、拖动/缩放与子组件协调。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  MAX_AGENT_QUEUE,
  aiUi,
  applyAiState,
  clearQueue,
  continueAgent,
  conversationMap,
  conversationModel,
  ensureConversation,
  enqueueAgentMessage,
  modelBadgeKey,
  newConversationForTab,
  removeConversationAttachment,
  removeQueuedMessage,
  retryAgent,
  sendAgentMessage,
  setAgentModel,
  stopAgent,
  syncAgentSettings,
} from "../agent";
import {
  agentPanelPosition,
  agentPanelSize,
  maxAgentPanelHeight,
  maxAgentPanelWidth,
  persistAgentPanelSize,
  setAgentPanelPosition,
  setAgentPanelSize,
} from "../agent-panel-size";
import { isParsingAttachments, hasPendingAttachments, workspaceRootForTab } from "../agent-files";
import { selectedAgentNode } from "../agent-node-context";
import { clearAgentUnread } from "../agent-notify";
import { panelWidths, panelsUi, setAgentPanelOpen } from "../focus";
import { activeSession, docTabs, isDocActive } from "../sessions";
import { docStore, ui } from "../store";
import { openSettings } from "../settings";
import { t } from "../i18n";
import { showToast } from "../toast";
import Icon from "./Icon.vue";
import AgentComposer from "./agent/AgentComposer.vue";
import AgentMessageList from "./agent/AgentMessageList.vue";
import "./agent/agent-panel.css";

const tabId = computed(() => activeSession().id);
const conv = computed(() => conversationMap[tabId.value] ?? null);
const model = computed(() => conversationModel(conv.value));
const models = computed(() => (aiUi.state?.models ?? []).filter((item) => item.toolCall !== false));
const configured = computed(() => aiUi.state?.configured === true);
const noticeSeen = computed(() => aiUi.state?.noticeSeen === true);
const vision = computed(() => model.value?.vision === true);
const selectedNode = computed(() => selectedAgentNode(docStore.doc.nodes, ui.selection));
const nodeContext = computed(() =>
  conv.value && !conv.value.nodeContextDismissed ? selectedNode.value : null,
);
const hasTurns = computed(() => (conv.value?.turns.length ?? 0) > 0);
const parsingAttachments = computed(() => isParsingAttachments(tabId.value));
const hasInput = computed(
  () =>
    !!conv.value &&
    (conv.value.draft.trim().length > 0 ||
      conv.value.attachments.length > 0 ||
      hasPendingAttachments(tabId.value)),
);
const canSend = computed(
  () =>
    !!conv.value &&
    !conv.value.running &&
    !parsingAttachments.value &&
    !!model.value &&
    configured.value &&
    (!conv.value.attachments.length || vision.value) &&
    hasInput.value,
);
const canQueue = computed(
  () =>
    !!conv.value &&
    conv.value.running &&
    !parsingAttachments.value &&
    !!model.value &&
    configured.value &&
    (!conv.value.attachments.length || vision.value) &&
    hasInput.value,
);
const draftPlaceholder = computed(() =>
  conv.value?.running
    ? t("ai.input.runningHint")
    : model.value
      ? t("ai.input.placeholder")
      : t("ai.input.selectModel"),
);

const messagesEl = ref<HTMLElement | null>(null);
const composerRef = ref<InstanceType<typeof AgentComposer> | null>(null);
const SCROLL_BOTTOM_THRESHOLD = 40;
const atBottom = ref(true);
const hasNewBelow = ref(false);
const showScrollButton = computed(() => !atBottom.value);
let smoothScrolling = false;

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_BOTTOM_THRESHOLD;
}

function scrollToBottomInstant(): void {
  const el = messagesEl.value;
  if (el) el.scrollTop = el.scrollHeight;
  atBottom.value = true;
  hasNewBelow.value = false;
  smoothScrolling = false;
}

function onMessagesScroll(): void {
  const el = messagesEl.value;
  if (!el) return;
  const near = isNearBottom(el);
  if (smoothScrolling && !near) return;
  smoothScrolling = false;
  atBottom.value = near;
  if (near) hasNewBelow.value = false;
}

function scrollToBottomSmooth(): void {
  const el = messagesEl.value;
  if (!el) return;
  smoothScrolling = true;
  const top = el.scrollHeight;
  try {
    el.scrollTo({ top, behavior: "smooth" });
  } catch {
    el.scrollTop = top;
  }
  atBottom.value = true;
  hasNewBelow.value = false;
}

function clearViewedUnread(): void {
  if (panelsUi.agent && isDocActive()) clearAgentUnread(tabId.value);
}

const viewport = ref({
  width: typeof window === "undefined" ? 1280 : window.innerWidth,
  height: typeof window === "undefined" ? 800 : window.innerHeight,
});
const workspaceHeight = computed(() => Math.max(400, viewport.value.height - 34));
const maxWidth = computed(() => maxAgentPanelWidth(viewport.value.width, 14));
const maxHeight = computed(() => maxAgentPanelHeight(viewport.value.height));
const displayWidth = computed(() => Math.min(agentPanelSize.width, maxWidth.value));
const displayHeight = computed(() => Math.min(agentPanelSize.height, maxHeight.value));
const defaultLeft = computed(() => (panelsUi.left ? panelWidths.left + 28 : 14));
const defaultTop = computed(() => Math.max(-34, workspaceHeight.value - displayHeight.value - 14));

function clampPanelX(value: number): number {
  return Math.min(Math.max(0, value), Math.max(0, viewport.value.width - displayWidth.value));
}

function clampPanelY(value: number): number {
  return Math.min(Math.max(-34, value), Math.max(-34, workspaceHeight.value - displayHeight.value));
}

const displayLeft = computed(() => clampPanelX(agentPanelPosition.x ?? defaultLeft.value));
const displayTop = computed(() => clampPanelY(agentPanelPosition.y ?? defaultTop.value));
const panelStyle = computed(() => ({
  left: `${displayLeft.value}px`,
  top: `${displayTop.value}px`,
  width: `${displayWidth.value}px`,
  height: `${displayHeight.value}px`,
  "--panel-height": `${displayHeight.value}px`,
}));

const draggingCard = ref(false);
let dragging: { startX: number; startY: number; startLeft: number; startTop: number } | null = null;
let dragCapture: { el: HTMLElement; pointerId: number } | null = null;
let resizing: {
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  startLeft: number;
  startTop: number;
  maxW: number;
  maxH: number;
} | null = null;

function onWindowResize(): void {
  viewport.value = { width: window.innerWidth, height: window.innerHeight };
}

function onDragMove(event: PointerEvent): void {
  if (!dragging) return;
  const left = dragging.startLeft + (event.clientX - dragging.startX);
  const top = dragging.startTop + (event.clientY - dragging.startY);
  setAgentPanelPosition(clampPanelX(left), clampPanelY(top));
}

function endDrag(): void {
  if (dragCapture) {
    try {
      dragCapture.el.releasePointerCapture(dragCapture.pointerId);
    } catch {
      // 指针已释放 / 元素已卸载
    }
    dragCapture = null;
  }
  if (!dragging) return;
  dragging = null;
  draggingCard.value = false;
  document.body.style.cursor = "";
  window.removeEventListener("pointermove", onDragMove);
  window.removeEventListener("pointerup", endDrag);
  window.removeEventListener("pointercancel", endDrag);
  persistAgentPanelSize();
}

function startDrag(event: PointerEvent): void {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("button, select, input, textarea, a, label, .resize-handle")) return;
  event.preventDefault();
  const header = event.currentTarget as HTMLElement | null;
  if (header?.setPointerCapture) {
    try {
      header.setPointerCapture(event.pointerId);
      dragCapture = { el: header, pointerId: event.pointerId };
    } catch {
      dragCapture = null;
    }
  }
  draggingCard.value = true;
  dragging = {
    startX: event.clientX,
    startY: event.clientY,
    startLeft: displayLeft.value,
    startTop: displayTop.value,
  };
  document.body.style.cursor = "grabbing";
  window.addEventListener("pointermove", onDragMove);
  window.addEventListener("pointerup", endDrag, { once: true });
  window.addEventListener("pointercancel", endDrag, { once: true });
}

function onResizeMove(event: PointerEvent): void {
  if (!resizing) return;
  const nextWidth = Math.min(resizing.maxW, Math.max(300, resizing.startW - (event.clientX - resizing.startX)));
  const nextHeight = Math.min(resizing.maxH, Math.max(320, resizing.startH - (event.clientY - resizing.startY)));
  const width = Math.min(resizing.maxW, Math.max(300, Math.round(nextWidth)));
  const height = Math.min(resizing.maxH, Math.max(320, Math.round(nextHeight)));
  setAgentPanelSize(width, height);
  const left = resizing.startLeft + (resizing.startW - width);
  const top = resizing.startTop + (resizing.startH - height);
  setAgentPanelPosition(left, top);
}

function endResize(): void {
  if (!resizing) return;
  resizing = null;
  window.removeEventListener("pointermove", onResizeMove);
  persistAgentPanelSize();
}

function startResize(event: PointerEvent): void {
  event.preventDefault();
  resizing = {
    startX: event.clientX,
    startY: event.clientY,
    startW: displayWidth.value,
    startH: displayHeight.value,
    startLeft: displayLeft.value,
    startTop: displayTop.value,
    maxW: maxWidth.value,
    maxH: maxHeight.value,
  };
  window.addEventListener("pointermove", onResizeMove);
  window.addEventListener("pointerup", endResize, { once: true });
}

onMounted(() => {
  window.addEventListener("resize", onWindowResize);
  window.addEventListener("focus", clearViewedUnread);
  void nextTick(scrollToBottomInstant);
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onWindowResize);
  window.removeEventListener("focus", clearViewedUnread);
  window.removeEventListener("pointermove", onDragMove);
  window.removeEventListener("pointerup", endDrag);
  window.removeEventListener("pointercancel", endDrag);
  window.removeEventListener("pointermove", onResizeMove);
  window.removeEventListener("pointerup", endResize);
  document.body.style.cursor = "";
});

watch(
  tabId,
  (id) => {
    if (isDocActive()) ensureConversation(id);
  },
  { immediate: true },
);

// 每个标签记住上次看到的选中节点；选区变化时恢复自动节点上下文（发送后暂停的逻辑依赖这里复位）。
const lastSelectionByTab = new Map<string, string | null>();
watch(
  [tabId, () => ui.selection.at(-1) ?? null],
  ([id, selected]) => {
    const previous = lastSelectionByTab.get(id);
    lastSelectionByTab.set(id, selected);
    if (previous !== undefined && previous !== selected) {
      const c = conversationMap[id];
      if (c) c.nodeContextDismissed = false;
    }
  },
  { immediate: true },
);

watch(
  () =>
    docTabs()
      .map((tab) => tab.id)
      .join("\u0000"),
  () => {
    if (isDocActive()) ensureConversation(activeSession().id);
  },
);

watch(
  [tabId, () => conv.value],
  () => {
    atBottom.value = true;
    hasNewBelow.value = false;
    smoothScrolling = false;
    void nextTick(scrollToBottomInstant);
  },
);

watch(
  [tabId, () => panelsUi.agent],
  () => clearViewedUnread(),
  { immediate: true },
);

watch(
  () => {
    const c = conv.value;
    if (!c) return "";
    const last = c.turns.at(-1);
    const tail =
      last?.role === "assistant"
        ? `${last.text.length}:${last.reasoning.length}:${last.steps.length}:${last.steps.map((s) => s.status).join(",")}`
        : "";
    return `${c.turns.length}:${tail}:${c.status}`;
  },
  () => {
    void nextTick(() => {
      const el = messagesEl.value;
      if (!el) return;
      if (atBottom.value) {
        el.scrollTop = el.scrollHeight;
      } else if (!smoothScrolling) {
        hasNewBelow.value = true;
      }
    });
  },
);

function focusComposer(): void {
  composerRef.value?.focus();
}

function dismissNotice(): void {
  void window.sqraft.ai.dismissNotice().then(applyAiState).catch(() => undefined);
}

function newSession(): void {
  const c = conv.value;
  if (!c || c.running) return;
  newConversationForTab(c.tabId);
  focusComposer();
}

function hidePanel(): void {
  setAgentPanelOpen(false);
}

function onDraftInput(value: string): void {
  if (conv.value) conv.value.draft = value;
}

async function send(): Promise<void> {
  const c = conv.value;
  if (!c) return;
  if (c.running) {
    if (!canQueue.value) return;
    if (c.queue.length >= MAX_AGENT_QUEUE) {
      showToast(t("ai.queue.full", { max: MAX_AGENT_QUEUE }), "error");
      return;
    }
    if (!enqueueAgentMessage(c.tabId, c.draft, c.attachments, nodeContext.value) && c.queue.length >= MAX_AGENT_QUEUE) {
      showToast(t("ai.queue.full", { max: MAX_AGENT_QUEUE }), "error");
    }
    return;
  }
  if (!canSend.value) return;
  const text = c.draft;
  const attachments = c.attachments;
  atBottom.value = true;
  hasNewBelow.value = false;
  void nextTick(scrollToBottomInstant);
  await sendAgentMessage(c.tabId, text, attachments, nodeContext.value);
  focusComposer();
}

function stop(): void {
  if (conv.value) stopAgent(conv.value.tabId);
}

async function generateDesignSpec(): Promise<void> {
  const c = conv.value;
  if (!c || c.running || !configured.value || !model.value || parsingAttachments.value) return;
  if (!workspaceRootForTab(c.tabId)) {
    showToast(t("ai.input.saveFirstForDesign"), "error");
    return;
  }
  atBottom.value = true;
  hasNewBelow.value = false;
  void nextTick(scrollToBottomInstant);
  await sendAgentMessage(c.tabId, t("ai.design.prompt"));
  focusComposer();
}

function pickModel(key: string): void {
  if (!conv.value) return;
  setAgentModel(conv.value.tabId, key);
  focusComposer();
}

function removeQueued(id: string): void {
  if (conv.value) removeQueuedMessage(conv.value.tabId, id);
}

function clearQueued(): void {
  if (conv.value) clearQueue(conv.value.tabId);
}

function removeAttachment(id: string): void {
  if (conv.value) removeConversationAttachment(conv.value.tabId, id);
}

function retry(): void {
  if (conv.value) void retryAgent(conv.value.tabId);
}

function resume(): void {
  if (conv.value) void continueAgent(conv.value.tabId);
}

function openConfig(): void {
  openSettings("ai");
}

function refreshState(): void {
  void syncAgentSettings();
}

const examples = computed(() => [t("ai.example.one"), t("ai.example.two"), t("ai.example.three")]);

function useExample(text: string): void {
  const c = conv.value;
  if (!c || c.running) return;
  c.draft = text;
  void send();
}
</script>

<template>
  <div class="agent-panel glass" :class="{ dragging: draggingCard }" :style="panelStyle">
    <div
      class="resize-handle"
      role="separator"
      aria-orientation="horizontal"
      :aria-label="t('ai.panel.resize')"
      @pointerdown="startResize"
    ></div>
    <div class="aurora" aria-hidden="true"></div>
    <header class="agent-head" @pointerdown="startDrag">
      <div class="orb">
        <Icon name="sparkles" :size="15" />
      </div>
      <div class="who">
        <span class="title">{{ t("ai.panel.title") }}</span>
        <span class="subtitle" :title="model ? `${model.providerName} · ${model.id}` : undefined">
          <span class="status-dot" :class="{ running: conv?.running }"></span>
          <template v-if="model">
            <span class="subtitle-provider">{{ model.providerName }}</span>
            <span class="subtitle-sep">·</span>
          </template>
          <span class="subtitle-text">{{ model ? model.name : t("ai.model.select") }}</span>
          <template v-if="model">
            <span class="subtitle-sep">·</span>
            <span class="subtitle-cap" :class="{ vision }">{{ t(modelBadgeKey(model)) }}</span>
          </template>
        </span>
      </div>
      <div class="head-actions">
        <button
          v-if="conv"
          class="ghost"
          type="button"
          :disabled="!hasTurns || conv.running"
          @click="newSession"
        >
          {{ t("ai.action.newSession") }}
        </button>
        <button class="ghost" type="button" @click="hidePanel">{{ t("ai.action.collapse") }}</button>
      </div>
    </header>

    <div v-if="aiUi.loaded && !noticeSeen" class="privacy-banner">
      <span>{{ t("ai.notice.text") }}</span>
      <button type="button" @click="dismissNotice">{{ t("ai.notice.dismiss") }}</button>
    </div>

    <div class="messages-wrap">
      <div ref="messagesEl" class="messages" @scroll="onMessagesScroll">
      <div v-if="!aiUi.loaded" class="empty-state">{{ t("ai.loading") }}</div>

      <div v-else-if="!configured" class="empty-state">
        <Icon name="sparkles" :size="20" class="empty-icon" />
        <p class="empty-title">{{ t("ai.empty.noKeyTitle") }}</p>
        <p class="empty-hint">{{ t("ai.empty.noKeyHint") }}</p>
        <button class="primary" type="button" @click="openConfig">{{ t("ai.empty.configure") }}</button>
      </div>

      <div v-else-if="!model" class="empty-state">
        <template v-if="models.length === 0">
          <p class="empty-title">{{ t("ai.empty.noModelsTitle") }}</p>
          <p class="empty-hint">{{ t("ai.empty.noModelsHint") }}</p>
          <button class="primary" type="button" @click="refreshState">{{ t("ai.action.retry") }}</button>
        </template>
        <template v-else>
          <p class="empty-title">{{ t("ai.empty.noModelTitle") }}</p>
          <p class="empty-hint">{{ t("ai.empty.noModelHint") }}</p>
        </template>
      </div>

      <div v-else-if="!hasTurns && conv" class="empty-state">
        <div class="examples">
          <p class="empty-title">{{ t("ai.empty.readyTitle") }}</p>
          <p class="empty-hint">{{ t("ai.empty.undoHint") }}</p>
          <button
            v-for="(example, index) in examples"
            :key="index"
            class="example"
            type="button"
            @click="useExample(example)"
          >
            <span class="example-dot" aria-hidden="true"></span>
            <span class="example-text">{{ example }}</span>
            <span class="example-arrow" aria-hidden="true">↗</span>
          </button>
        </div>
      </div>

      <template v-else-if="conv">
        <AgentMessageList
          :turns="conv.turns"
          :error="conv.error"
          :can-retry="conv.canRetry"
          :can-continue="conv.canContinue"
          @retry="retry"
          @continue="resume"
        />
      </template>
      </div>
      <button
        v-if="showScrollButton"
        class="scroll-bottom"
        type="button"
        :aria-label="hasNewBelow ? t('ai.scrollBottomNew') : t('ai.scrollBottom')"
        :title="hasNewBelow ? t('ai.scrollBottomNew') : t('ai.scrollBottom')"
        @click="scrollToBottomSmooth"
      >
        <Icon name="arrow-down" :size="14" />
        <span v-if="hasNewBelow" class="scroll-dot" aria-hidden="true"></span>
      </button>
    </div>

    <AgentComposer
      v-if="conv && configured && models.length > 0"
      :key="tabId"
      ref="composerRef"
      :conv="conv"
      :model="model"
      :models="models"
      :configured="configured"
      :vision="vision"
      :can-send="canSend"
      :can-queue="canQueue"
      :placeholder="draftPlaceholder"
      @send="send"
      @stop="stop"
      @draft-input="onDraftInput"
      @remove-attachment="removeAttachment"
      @clear-queue="clearQueued"
      @remove-queue="removeQueued"
      @select-model="pickModel"
      @generate-design="generateDesignSpec"
    />
  </div>
</template>
