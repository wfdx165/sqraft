<script setup lang="ts">
/** 「AI」分类：多供应商配置（官方供应商 + 自定义 OpenAI-compatible 供应商）。 */
import { computed, onMounted, ref, watch } from "vue";
import type {
  AiActionResult,
  AiCustomModelConfig,
  AiErrorCode,
  AiModelSummary,
  AiProviderState,
} from "../../../shared/ipc";
import { aiErrorMessage, aiUi, applyAiState, syncAgentSettings } from "../../agent";
import { t } from "../../i18n";
import { showToast } from "../../toast";

const NEW_ID = "__new__";
const DEFAULT_CONTEXT = 131_072;
const DEFAULT_OUTPUT = 8_192;

const selectedId = ref("opencode-go");
const apiKey = ref("");
const saving = ref(false);
const testing = ref(false);
const clearing = ref(false);
const toggling = ref<string | null>(null);
const message = ref("");
const messageBad = ref(false);
const confirmDelete = ref(false);

const customName = ref("");
const customBaseUrl = ref("");
const customKey = ref("");
const customModels = ref<AiCustomModelConfig[]>([]);
const newModelId = ref("");
const fetching = ref(false);
const savingCustom = ref(false);
const customMessage = ref("");
const customMessageBad = ref(false);

const state = computed(() => aiUi.state);
const providers = computed(() => state.value?.providers ?? []);
const selected = computed<AiProviderState | null>(
  () => providers.value.find((provider) => provider.id === selectedId.value) ?? null,
);
const isNew = computed(() => selectedId.value === NEW_ID);
const isCustom = computed(() => isNew.value || selected.value?.official === false);
const isOfficial = computed(() => !isNew.value && selected.value?.official === true);
const configured = computed(() => selected.value?.configured === true);
const hasKey = computed(() => Boolean(selected.value?.keyMask));
const busy = computed(() => saving.value || testing.value || clearing.value);
const customBusy = computed(() => fetching.value || savingCustom.value);
const providerName = computed(
  () => selected.value?.name ?? (isNew.value ? t("ai.settings.customProviderName") : ""),
);
const keyPlaceholder = computed(() =>
  hasKey.value
    ? t("ai.settings.keySavedPlaceholder")
    : isCustom.value
      ? t("ai.settings.keyOptionalPlaceholder")
      : t("ai.settings.keyPlaceholder", { provider: providerName.value }),
);
const badgeKey = computed(() => {
  if (isCustom.value) return "ai.settings.customBadge";
  const protocol = selected.value?.protocol ?? "openai";
  return `ai.settings.protocol.${protocol}`;
});

onMounted(() => {
  void syncAgentSettings().then(() => {
    const current = aiUi.state;
    if (current?.selectedModel) {
      const model = current.models.find((item) => item.key === current.selectedModel);
      if (model && current.providers.some((provider) => provider.id === model.providerId)) {
        selectedId.value = model.providerId;
      }
    }
    syncForms();
  });
});

function errorText(result: AiActionResult): string {
  return aiErrorMessage({
    code: (result.code ?? "unknown") as AiErrorCode,
    status: result.status,
    detail: result.detail,
  });
}

function setOfficialMessage(text: string, bad: boolean): void {
  message.value = text;
  messageBad.value = bad;
}

function setCustomMessage(text: string, bad: boolean): void {
  customMessage.value = text;
  customMessageBad.value = bad;
}

function cloneModels(models: AiCustomModelConfig[]): AiCustomModelConfig[] {
  return models.map((model) => ({
    id: model.id,
    name: model.name || model.id,
    vision: model.vision,
    toolCall: model.toolCall,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
  }));
}

function syncForms(): void {
  apiKey.value = "";
  setOfficialMessage("", false);
  setCustomMessage("", false);
  confirmDelete.value = false;
  newModelId.value = "";
  if (isNew.value) {
    customName.value = "";
    customBaseUrl.value = "";
    customKey.value = "";
    customModels.value = [];
    return;
  }
  if (selected.value && !selected.value.official) {
    customName.value = selected.value.name;
    customBaseUrl.value = selected.value.baseUrl;
    customKey.value = "";
    customModels.value = cloneModels(selected.value.models);
  }
}

watch(
  () => providers.value.map((provider) => provider.id).join("\u0000"),
  () => {
    if (selectedId.value !== NEW_ID && !selected.value) {
      selectedId.value = "opencode-go";
      syncForms();
    }
  },
);

function changeSelection(id: string): void {
  selectedId.value = id;
  syncForms();
}

watch(
  () => {
    const provider = selected.value;
    if (!provider || provider.official) return provider?.id ?? "";
    return `${provider.id}|${provider.name}|${provider.baseUrl}|${provider.models.length}|${provider.keyMask ?? ""}`;
  },
  () => {
    if (isNew.value) return;
    if (selected.value && !selected.value.official) {
      customName.value = selected.value.name;
      customBaseUrl.value = selected.value.baseUrl;
      customModels.value = cloneModels(selected.value.models);
    }
  },
);

function selectProvider(id: string): void {
  if (busy.value || customBusy.value) return;
  changeSelection(id);
}

function addCustomDraft(): void {
  if (busy.value || customBusy.value) return;
  changeSelection(NEW_ID);
}

async function saveOfficial(): Promise<void> {
  const provider = selected.value;
  if (!provider || busy.value) return;
  const key = apiKey.value.trim();
  if (!key) {
    setOfficialMessage(t("ai.error.emptyKey"), true);
    return;
  }
  saving.value = true;
  try {
    const result = await window.sqraft.ai.saveKey(provider.id, key);
    applyAiState(result.state);
    if (!result.ok) {
      setOfficialMessage(errorText(result), true);
      showToast(t("ai.settings.saveFailed"), "error");
      return;
    }
    apiKey.value = "";
    const text = t("ai.settings.savedOk", { count: result.modelCount ?? 0 });
    setOfficialMessage(text, false);
    showToast(text);
  } catch (error) {
    setOfficialMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    saving.value = false;
  }
}

async function testOfficial(): Promise<void> {
  const provider = selected.value;
  if (!provider || busy.value) return;
  testing.value = true;
  try {
    const key = apiKey.value.trim();
    const result = await window.sqraft.ai.test(provider.id, key || undefined);
    applyAiState(result.state);
    if (!result.ok) {
      setOfficialMessage(errorText(result), true);
      return;
    }
    setOfficialMessage(t("ai.settings.testOk", { count: result.modelCount ?? 0 }), false);
  } catch (error) {
    setOfficialMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    testing.value = false;
  }
}

async function copySavedKey(): Promise<void> {
  const provider = selected.value;
  if (!provider || !provider.keyMask) return;
  try {
    const result = await window.sqraft.ai.copyKey(provider.id);
    if (!result.ok) {
      showToast(t("ai.settings.copyFailed"), "error");
      return;
    }
    showToast(t("common.copied"));
  } catch {
    showToast(t("ai.settings.copyFailed"), "error");
  }
}

async function clearOfficialKey(): Promise<void> {
  const provider = selected.value;
  if (!provider || busy.value) return;
  clearing.value = true;
  try {
    const result = await window.sqraft.ai.clearKey(provider.id);
    applyAiState(result.state);
    apiKey.value = "";
    const text = t("ai.settings.cleared");
    setOfficialMessage(text, false);
    showToast(text);
  } catch (error) {
    setOfficialMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    clearing.value = false;
  }
}

function mergeFetchedModels(fetched: AiModelSummary[]): void {
  const existing = new Map(customModels.value.map((model) => [model.id, model]));
  for (const model of fetched) {
    const current = existing.get(model.id);
    if (current) {
      if ((!current.name || current.name === current.id) && model.name && model.name !== model.id) {
        current.name = model.name;
      }
      continue;
    }
    const added: AiCustomModelConfig = {
      id: model.id,
      name: model.name || model.id,
      vision: false,
      toolCall: true,
      contextWindow: DEFAULT_CONTEXT,
      maxOutput: DEFAULT_OUTPUT,
    };
    customModels.value.push(added);
    existing.set(model.id, added);
  }
  customModels.value = cloneModels(customModels.value);
}

async function fetchCustomModels(): Promise<void> {
  if (!isCustom.value || customBusy.value) return;
  if (!customBaseUrl.value.trim()) {
    setCustomMessage(t("ai.settings.baseUrlRequired"), true);
    return;
  }
  fetching.value = true;
  try {
    const result = await window.sqraft.ai.fetchModels({
      providerId: isNew.value ? null : selected.value?.id ?? null,
      baseUrl: customBaseUrl.value.trim(),
      apiKey: customKey.value.trim() || undefined,
    });
    if (!result.ok) {
      setCustomMessage(
        aiErrorMessage({
          code: (result.code ?? "unknown") as AiErrorCode,
          status: result.status,
          detail: result.detail,
        }),
        true,
      );
      return;
    }
    mergeFetchedModels(result.models);
    setCustomMessage(t("ai.settings.fetchedOk", { count: result.models.length }), false);
  } catch (error) {
    setCustomMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    fetching.value = false;
  }
}

function addManualModel(): void {
  const id = newModelId.value.trim();
  if (!id) return;
  if (customModels.value.some((model) => model.id === id)) {
    setCustomMessage(t("ai.settings.modelExists", { id }), true);
    return;
  }
  customModels.value.push({
    id,
    name: id,
    vision: false,
    toolCall: true,
    contextWindow: DEFAULT_CONTEXT,
    maxOutput: DEFAULT_OUTPUT,
  });
  newModelId.value = "";
  setCustomMessage("", false);
}

function removeModel(index: number): void {
  customModels.value.splice(index, 1);
}

async function saveCustom(): Promise<void> {
  if (!isCustom.value || customBusy.value) return;
  const name = customName.value.trim();
  const baseUrl = customBaseUrl.value.trim();
  if (!name) {
    setCustomMessage(t("ai.settings.nameRequired"), true);
    return;
  }
  if (!baseUrl) {
    setCustomMessage(t("ai.settings.baseUrlRequired"), true);
    return;
  }
  savingCustom.value = true;
  try {
    const result = await window.sqraft.ai.saveCustom({
      id: isNew.value ? null : selected.value?.id ?? null,
      name,
      baseUrl,
      apiKey: customKey.value.trim() || undefined,
      models: cloneModels(customModels.value),
      autoFetch: isNew.value || customModels.value.length === 0,
    });
    applyAiState(result.state);
    if (!result.ok) {
      setCustomMessage(errorText(result), true);
      showToast(t("ai.settings.saveFailed"), "error");
      return;
    }
    const targetId = result.providerId ?? selected.value?.id ?? null;
    if (targetId) selectedId.value = targetId;
    syncForms();
    const text = t("ai.settings.savedCustomOk", { count: result.modelCount ?? 0 });
    setCustomMessage(text, false);
    showToast(text);
  } catch (error) {
    setCustomMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    savingCustom.value = false;
  }
}

async function clearCustomKey(): Promise<void> {
  const provider = selected.value;
  if (!provider || provider.official || customBusy.value) return;
  clearing.value = true;
  try {
    const result = await window.sqraft.ai.clearKey(provider.id);
    applyAiState(result.state);
    customKey.value = "";
    const text = t("ai.settings.cleared");
    setCustomMessage(text, false);
    showToast(text);
  } catch (error) {
    setCustomMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    clearing.value = false;
  }
}

async function deleteCustom(): Promise<void> {
  const provider = selected.value;
  if (!provider || provider.official || customBusy.value) return;
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  confirmDelete.value = false;
  savingCustom.value = true;
  try {
    const result = await window.sqraft.ai.deleteProvider(provider.id);
    applyAiState(result.state);
    if (!result.ok) {
      setCustomMessage(errorText(result), true);
      return;
    }
    selectedId.value = "opencode-go";
    syncForms();
    const text = t("ai.settings.deleted");
    setCustomMessage(text, false);
    showToast(text);
  } catch (error) {
    setCustomMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    savingCustom.value = false;
  }
}

function providerStatus(provider: AiProviderState): string {
  if (!provider.enabled) return t("ai.settings.disabled");
  return provider.configured ? t("ai.settings.configured") : t("ai.settings.notConfigured");
}

async function toggleProvider(provider: AiProviderState): Promise<void> {
  if (toggling.value || busy.value || customBusy.value) return;
  toggling.value = provider.id;
  try {
    const result = await window.sqraft.ai.setProviderEnabled(provider.id, !provider.enabled);
    applyAiState(result.state);
    if (!result.ok) showToast(errorText(result), "error");
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  } finally {
    toggling.value = null;
  }
}

</script>

<template>
  <div class="ai-settings">
    <aside class="provider-nav">
      <div class="nav-title">{{ t("ai.settings.providers") }}</div>
      <div v-for="provider in providers" :key="provider.id" class="provider-row">
        <button
          class="provider-item"
          :class="{ on: provider.id === selectedId }"
          type="button"
          @click="selectProvider(provider.id)"
        >
          <span
            class="provider-dot"
            :class="{ configured: provider.enabled && provider.configured }"
          ></span>
          <span class="provider-item-main">
            <span class="provider-item-name">{{ provider.name }}</span>
            <span class="provider-item-status">{{ providerStatus(provider) }}</span>
          </span>
        </button>
        <button
          class="provider-switch"
          :class="{ on: provider.enabled }"
          type="button"
          role="switch"
          :aria-checked="provider.enabled"
          :aria-label="provider.enabled ? t('ai.settings.disableProvider') : t('ai.settings.enableProvider')"
          :title="provider.enabled ? t('ai.settings.disableProvider') : t('ai.settings.enableProvider')"
          :disabled="toggling === provider.id || busy || customBusy"
          @click="toggleProvider(provider)"
        >
          <span class="switch-thumb"></span>
        </button>
      </div>
      <button
        class="provider-add"
        :class="{ on: isNew }"
        type="button"
        @click="addCustomDraft"
      >
        + {{ t("ai.settings.addCustom") }}
      </button>
    </aside>

    <div class="provider-detail">
      <p class="hint notice">
        {{ t("ai.settings.notice", { provider: isCustom ? (customName.trim() || t("ai.settings.customProviderName")) : providerName }) }}
      </p>
      <p v-if="selected && !selected.enabled && (selected.configured || !selected.official)" class="hint disabled-hint">
        {{ t("ai.settings.disabledHint") }}
      </p>

      <section v-if="!isCustom && selected">
        <div class="provider-head">
          <span class="provider-name">{{ selected.name }}</span>
          <span class="badge">{{ t(badgeKey) }}</span>
        </div>
        <div class="label"><span>{{ t("ai.settings.baseUrl") }}</span></div>
        <div class="readonly-url">{{ selected.baseUrl }}</div>
        <p class="hint">{{ t("ai.settings.baseUrlHint") }}</p>
      </section>

      <section v-if="isOfficial">
        <div class="label">
          <span>{{ t("ai.settings.key") }}</span>
          <span v-if="configured" class="mask">
            {{ t("ai.settings.keySaved", { mask: selected?.keyMask ?? "••••" }) }}
          </span>
        </div>
        <div class="key-row">
          <input
            v-model="apiKey"
            class="input"
            type="password"
            :placeholder="keyPlaceholder"
            autocomplete="off"
            spellcheck="false"
          />
          <button class="action" type="button" :disabled="!hasKey || busy" @click="copySavedKey">
            {{ t("ai.action.copy") }}
          </button>
        </div>
        <p class="hint">{{ t("ai.settings.keyHint") }}</p>
        <div class="buttons">
          <button class="action primary" type="button" :disabled="busy || !apiKey.trim()" @click="saveOfficial">
            {{ saving ? t("ai.settings.saving") : t("ai.settings.save") }}
          </button>
          <button class="action" type="button" :disabled="busy || (!apiKey.trim() && !configured)" @click="testOfficial">
            {{ testing ? t("ai.settings.testing") : t("ai.settings.test") }}
          </button>
          <button v-if="configured" class="action danger" type="button" :disabled="busy" @click="clearOfficialKey">
            {{ t("ai.settings.clear") }}
          </button>
        </div>
        <p v-if="message" class="result" :class="{ bad: messageBad }">{{ message }}</p>
        <p class="hint">{{ t("ai.settings.modelHint") }}</p>
      </section>

      <template v-if="isCustom">
        <section>
          <div class="provider-head">
            <span class="provider-name">{{ isNew ? t("ai.settings.addCustom") : selected?.name }}</span>
            <span class="badge">{{ t("ai.settings.customBadge") }}</span>
          </div>
          <div class="label"><span>{{ t("ai.settings.customName") }}</span></div>
          <input
            v-model="customName"
            class="input"
            type="text"
            :placeholder="t('ai.settings.customNamePlaceholder')"
            autocomplete="off"
            spellcheck="false"
          />
          <div class="label spaced"><span>{{ t("ai.settings.baseUrl") }}</span></div>
          <input
            v-model="customBaseUrl"
            class="input mono"
            type="text"
            placeholder="https://api.example.com/v1"
            autocomplete="off"
            spellcheck="false"
          />
          <p class="hint">{{ t("ai.settings.customBaseUrlHint") }}</p>
        </section>

        <section>
          <div class="label">
            <span>{{ t("ai.settings.key") }}</span>
            <span v-if="selected && !selected.official && selected.keyMask" class="mask">
              {{ t("ai.settings.keySaved", { mask: selected.keyMask }) }}
            </span>
          </div>
          <div class="key-row">
            <input
              v-model="customKey"
              class="input"
              type="password"
              :placeholder="keyPlaceholder"
              autocomplete="off"
              spellcheck="false"
            />
            <button class="action" type="button" :disabled="!hasKey || customBusy" @click="copySavedKey">
              {{ t("ai.action.copy") }}
            </button>
          </div>
          <p class="hint">{{ t("ai.settings.keyOptionalHint") }}</p>
          <div v-if="selected && !selected.official && selected.keyMask" class="buttons">
            <button class="action danger" type="button" :disabled="customBusy" @click="clearCustomKey">
              {{ t("ai.settings.clear") }}
            </button>
          </div>
        </section>

        <section>
          <div class="section-head">
            <div class="label"><span>{{ t("ai.settings.models") }}</span></div>
            <button class="action" type="button" :disabled="customBusy || !customBaseUrl.trim()" @click="fetchCustomModels">
              {{ fetching ? t("ai.settings.fetching") : t("ai.settings.fetchModels") }}
            </button>
          </div>
          <p class="hint">{{ t("ai.settings.modelsHint") }}</p>

          <div class="model-add-row">
            <input
              v-model="newModelId"
              class="input mono"
              type="text"
              :placeholder="t('ai.settings.addModelPlaceholder')"
              autocomplete="off"
              spellcheck="false"
              @keydown.enter.prevent="addManualModel"
            />
            <button class="action" type="button" :disabled="!newModelId.trim()" @click="addManualModel">
              {{ t("ai.settings.addModel") }}
            </button>
          </div>
          <p class="hint">{{ t("ai.settings.manualModelHint") }}</p>

          <div v-if="customModels.length === 0" class="models-empty">{{ t("ai.settings.noModels") }}</div>
          <div v-else class="custom-models">
            <div v-for="(model, index) in customModels" :key="model.id" class="custom-model">
              <div class="custom-model-main">
                <span class="custom-model-id">{{ model.id }}</span>
                <button
                  class="remove"
                  type="button"
                  :aria-label="t('ai.input.remove')"
                  @click="removeModel(index)"
                >
                  ✕
                </button>
              </div>
              <div class="custom-model-caps">
                <label class="cap-check">
                  <input v-model="model.vision" type="checkbox" />
                  <span>{{ t("ai.settings.modelVision") }}</span>
                </label>
                <label class="cap-check">
                  <input v-model="model.toolCall" type="checkbox" />
                  <span>{{ t("ai.settings.modelToolCall") }}</span>
                </label>
                <label class="cap-number">
                  <span>{{ t("ai.settings.modelContext") }}</span>
                  <input v-model.number="model.contextWindow" type="number" min="1" step="1024" />
                </label>
                <label class="cap-number">
                  <span>{{ t("ai.settings.modelOutput") }}</span>
                  <input v-model.number="model.maxOutput" type="number" min="1" step="1024" />
                </label>
              </div>
            </div>
          </div>
        </section>

        <section>
          <div class="buttons">
            <button class="action primary" type="button" :disabled="customBusy" @click="saveCustom">
              {{ savingCustom ? t("ai.settings.savingCustom") : t("ai.settings.saveCustom") }}
            </button>
            <button
              v-if="selected && !selected.official"
              class="action danger"
              type="button"
              :disabled="customBusy"
              @click="deleteCustom"
            >
              {{ confirmDelete ? t("ai.settings.deleteConfirm") : t("ai.settings.deleteCustom") }}
            </button>
            <button
              v-if="confirmDelete"
              class="action"
              type="button"
              :disabled="customBusy"
              @click="confirmDelete = false"
            >
              {{ t("common.cancel") }}
            </button>
          </div>
          <p v-if="customMessage" class="result" :class="{ bad: customMessageBad }">{{ customMessage }}</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ai-settings {
  display: flex;
  gap: 16px;
  min-height: 100%;
  align-items: flex-start;
}

.provider-nav {
  flex: none;
  width: 170px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-right: 12px;
  border-right: 1px solid var(--hairline);
}

.nav-title {
  padding: 0 8px 6px;
  font-size: 10px;
  color: var(--text-faint);
}

.provider-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.provider-item {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  padding: 7px 8px;
  text-align: left;
  font-family: inherit;
  color: var(--text-dim);
  cursor: pointer;
}

.provider-item:hover,
.provider-add:hover {
  background: var(--tint-5);
}

.provider-item.on,
.provider-add.on {
  background: rgba(79, 70, 229, 0.1);
  color: var(--text);
}

.provider-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--hairline-strong, #cbd5e1);
}

.provider-dot.configured {
  background: #22c55e;
}

.provider-item-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.provider-item-name {
  font-size: 11.5px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-item-status {
  font-size: 9px;
  color: var(--text-faint);
}

.provider-switch {
  flex: none;
  position: relative;
  width: 26px;
  height: 15px;
  border: 1px solid var(--hairline-strong, #cbd5e1);
  border-radius: 999px;
  background: var(--tint-5);
  padding: 0;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease);
}

.provider-switch.on {
  background: var(--accent);
  border-color: var(--accent);
}

.provider-switch:disabled {
  opacity: 0.5;
  cursor: default;
}

.switch-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.2);
  transition: transform var(--dur-fast) var(--ease);
}

.provider-switch.on .switch-thumb {
  transform: translateX(11px);
}

.provider-add {
  margin-top: 6px;
  border: 1px dashed var(--hairline);
  border-radius: 8px;
  background: transparent;
  padding: 7px 8px;
  font-family: inherit;
  font-size: 10.5px;
  color: var(--text-dim);
  text-align: left;
  cursor: pointer;
}

.provider-detail {
  flex: 1;
  min-width: 0;
}

.hint {
  margin: 0 0 14px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}

.notice {
  margin-bottom: 12px;
}

.disabled-hint {
  margin-bottom: 14px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.1);
  color: #92400e;
}

section + section {
  margin-top: 16px;
}

.provider-head,
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.provider-head {
  justify-content: flex-start;
}

.provider-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.badge {
  border: 1px solid var(--hairline);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 10px;
  color: var(--text-faint);
}

.label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-faint);
  margin-bottom: 6px;
}

.label.spaced {
  margin-top: 12px;
}

.section-head .label {
  margin-bottom: 0;
}

.mask {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-dim);
}

.readonly-url {
  border: 1px solid var(--hairline);
  background: var(--tint-3, transparent);
  border-radius: 6px;
  padding: 6px 8px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  user-select: all;
  margin-bottom: 8px;
}

.key-row,
.model-add-row {
  display: flex;
  gap: 6px;
}

.input {
  flex: 1;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--hairline);
  background: var(--tint-3, transparent);
  color: var(--text);
  border-radius: 6px;
  padding: 6px 8px;
  font-family: inherit;
  font-size: 12px;
  outline: none;
}

.input.mono {
  font-family: var(--mono);
  font-size: 11px;
}

.input:focus {
  border-color: rgba(99, 102, 241, 0.45);
  background: var(--surface);
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.action {
  border: 1px solid var(--hairline);
  border-radius: 6px;
  background: var(--tint-3, transparent);
  padding: 5px 11px;
  font-family: inherit;
  font-size: 11px;
  color: var(--text);
  cursor: pointer;
}

.action:hover:not(:disabled) {
  background: var(--tint-5);
}

.action.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.action.primary:hover:not(:disabled) {
  background: var(--accent-strong, var(--accent));
}

.action.danger {
  color: #dc2626;
}

.action:disabled {
  opacity: 0.45;
  cursor: default;
}

.result {
  margin: 8px 0 0;
  font-size: 11px;
  color: #15803d;
}

.result.bad {
  color: #dc2626;
}

.custom-models {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}

.models-empty {
  border: 1px dashed var(--hairline);
  border-radius: 8px;
  padding: 14px;
  text-align: center;
  font-size: 11px;
  color: var(--text-faint);
}

.custom-model {
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 7px 8px;
  background: var(--tint-3, transparent);
}

.custom-model-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.custom-model-id {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remove {
  border: none;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
  padding: 2px 4px;
  font-size: 10px;
}

.remove:hover {
  color: #dc2626;
}

.custom-model-caps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 6px;
  font-size: 10px;
  color: var(--text-dim);
}

.cap-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.cap-number {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cap-number input {
  width: 78px;
  border: 1px solid var(--hairline);
  border-radius: 5px;
  background: var(--surface);
  padding: 2px 5px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text);
}
</style>
