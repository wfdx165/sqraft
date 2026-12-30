<script setup lang="ts">
import type { AgentQueuedMessage } from "../../agent";
import { t } from "../../i18n";

defineProps<{
  queue: AgentQueuedMessage[];
  paused: boolean;
}>();

const emit = defineEmits<{
  (e: "clear"): void;
  (e: "remove", id: string): void;
}>();
</script>

<template>
  <div class="queue-panel">
    <div class="queue-head">
      <span class="queue-title">{{ t("ai.queue.title", { count: queue.length }) }}</span>
      <button class="ghost small" type="button" @click="emit('clear')">{{ t("ai.queue.clear") }}</button>
    </div>
    <div class="queue-items">
      <div v-for="item in queue" :key="item.id" class="queue-item">
        <span class="queue-text">{{
          item.text || (item.files.length > 0 ? item.files.map((file) => file.name).join("、") : t("ai.input.image"))
        }}</span>
        <span v-if="item.images.length > 0" class="queue-thumbs">
          <img v-for="image in item.images" :key="image.id" :src="image.dataUrl" :alt="image.name" />
        </span>
        <button
          class="queue-remove"
          type="button"
          :aria-label="t('ai.input.remove')"
          @click="emit('remove', item.id)"
        >
          ✕
        </button>
      </div>
    </div>
    <div v-if="paused" class="queue-paused">{{ t("ai.queue.paused") }}</div>
  </div>
</template>
