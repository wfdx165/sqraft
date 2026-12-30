<script setup lang="ts">
import type { AgentAssistantTurn, AgentErrorInfo, AgentToolStep, AgentTurn } from "../../agent";
import { aiErrorMessage } from "../../agent";
import { t } from "../../i18n";
import { showToast } from "../../toast";
import Icon from "../Icon.vue";

defineProps<{
  turns: AgentTurn[];
  error: AgentErrorInfo | null;
  canRetry: boolean;
  canContinue: boolean;
}>();

const emit = defineEmits<{
  (e: "retry"): void;
  (e: "continue"): void;
}>();

interface TextSegment {
  type: "text" | "code";
  text: string;
}

/** 极简安全渲染：只拆出 ``` 代码块，其余按纯文本显示，不解析 HTML。 */
function segmentsOf(text: string): TextSegment[] {
  const parts: TextSegment[] = [];
  const re = /```([\w-]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push({ type: "text", text: text.slice(last, match.index) });
    parts.push({ type: "code", text: match[2] ?? "" });
    last = re.lastIndex;
  }
  if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
  return parts.length > 0 ? parts : [{ type: "text", text }];
}

function preview(text: string, limit = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function copy(text: string): void {
  window.sqraft.app.copyText(text);
  showToast(t("common.copied"));
}

function toggleReasoning(turn: AgentAssistantTurn): void {
  turn.expandedReasoning = !turn.expandedReasoning;
}

function toggleStep(step: AgentToolStep): void {
  step.expanded = !step.expanded;
}
</script>

<template>
  <template v-for="turn in turns" :key="turn.id">
    <div v-if="turn.role === 'notice'" class="notice-row">{{ t("ai.context.compressed") }}</div>

    <div v-else-if="turn.role === 'user'" class="msg user">
      <div v-if="turn.text" class="bubble">{{ turn.text }}</div>
      <div v-if="turn.node" class="user-node">
        <span class="user-node-tag" :title="`${turn.node.type} · ${turn.node.id}`">
          <span class="file-chip-kind">{{ turn.node.type }}</span>
          <span>{{ turn.node.name }}</span>
          <span class="user-node-id">{{ turn.node.id }}</span>
        </span>
      </div>
      <div v-if="turn.files && turn.files.length > 0" class="user-files">
        <span v-for="file in turn.files" :key="file.name" class="user-file" :title="file.name">
          <span class="file-chip-kind">{{ file.kind.toUpperCase() }}</span>
          <span>{{ file.name }}</span>
          <span v-if="file.truncated" class="file-chip-meta">{{ t("ai.input.attachmentTruncated") }}</span>
        </span>
      </div>
      <div v-if="turn.images.length > 0" class="user-images">
        <img
          v-for="image in turn.images"
          :key="image.id"
          :src="image.dataUrl"
          :alt="image.name"
          class="user-image"
        />
      </div>
    </div>

    <div v-else class="msg assistant">
      <div v-if="turn.reasoning" class="reasoning">
        <button class="fold" type="button" @click="toggleReasoning(turn)">
          <Icon name="chevron" :size="11" :class="{ open: turn.expandedReasoning }" />
          <span>{{ t("ai.reasoning") }}</span>
        </button>
        <pre v-if="turn.expandedReasoning" class="reasoning-text">{{ turn.reasoning }}</pre>
      </div>

      <div v-if="turn.steps.length > 0" class="steps">
        <div v-for="step in turn.steps" :key="step.id" class="step" :class="step.status">
          <button class="step-head" type="button" @click="toggleStep(step)">
            <Icon name="chevron" :size="11" :class="{ open: step.expanded }" />
            <span class="step-name">{{ step.name }}</span>
            <span class="step-status">{{ t(`ai.step.${step.status}`) }}</span>
          </button>
          <div class="step-summary">
            <span>{{ step.error || preview(step.result || step.argsSummary) }}</span>
            <button v-if="step.error" class="ghost small" type="button" @click="copy(step.error)">
              {{ t("ai.action.copy") }}
            </button>
          </div>
          <div v-if="step.expanded" class="step-detail">
            <div class="detail-label">{{ t("ai.step.args") }}</div>
            <pre>{{ step.args }}</pre>
            <template v-if="step.result || step.error">
              <div class="detail-label">{{ step.error ? t("ai.step.error") : t("ai.step.result") }}</div>
              <pre>{{ step.error || step.result }}</pre>
            </template>
          </div>
        </div>
      </div>

      <template v-if="turn.text">
        <div class="text">
          <template v-for="(segment, index) in segmentsOf(turn.text)" :key="index">
            <div v-if="segment.type === 'code'" class="code-wrap">
              <button class="ghost small code-copy" type="button" @click="copy(segment.text)">
                {{ t("ai.action.copy") }}
              </button>
              <pre class="code"><code>{{ segment.text }}</code></pre>
            </div>
            <div v-else class="plain">{{ segment.text }}</div>
          </template>
        </div>
        <div class="msg-actions">
          <button class="ghost small" type="button" @click="copy(turn.text)">{{ t("ai.action.copy") }}</button>
        </div>
      </template>
    </div>
  </template>

  <div v-if="error" class="banner error">
    <span class="banner-text">{{ aiErrorMessage(error) }}</span>
    <span class="banner-actions">
      <button type="button" @click="copy(aiErrorMessage(error))">{{ t("ai.action.copy") }}</button>
      <button v-if="canRetry" type="button" @click="emit('retry')">{{ t("ai.action.retry") }}</button>
    </span>
  </div>
  <div v-else-if="canContinue" class="banner stopped">
    <span>{{ t("ai.status.stopped") }}</span>
    <button type="button" @click="emit('continue')">{{ t("ai.action.continue") }}</button>
  </div>
</template>
