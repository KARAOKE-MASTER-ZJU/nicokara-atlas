<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useFavoritesStore } from "./favorites-store.ts";

const account = useAccountStore(),
  favorites = useFavoritesStore(),
  notify = useNotice();
const mode = ref<"create" | "picker" | null>(null);
const open = computed({
  get: () => mode.value !== null,
  set: (value) => {
    if (!value) mode.value = null;
  },
});
const collectionName = ref(""),
  newCollectionId = ref(""),
  errorText = ref("");
const processing = ref(false),
  reading = ref(false),
  failedRead = ref(false);
const selected = ref<string[]>([]),
  initial = ref<string[]>([]),
  itemIds = ref<string[]>([]);
const pickerBack = ref(false);
const pickerOptions = useTemplateRef("pickerOptions");
const bulk = computed(() => itemIds.value.length > 1);
// 新建合集时没填名称，「创建合集」不可点
const nameBlank = computed(
  () => mode.value === "create" && !collectionName.value.trim(),
);
const dirty = computed(() =>
  mode.value === "create"
    ? Boolean(collectionName.value.trim())
    : selected.value.length !== initial.value.length ||
      selected.value.some((id) => !initial.value.includes(id)),
);
watch(
  () => account.epoch,
  () => {
    mode.value = null;
  },
);

function showCreate(fromPicker = false) {
  collectionName.value = errorText.value = "";
  newCollectionId.value = crypto.randomUUID();
  pickerBack.value = fromPicker;
  mode.value = "create";
}

async function showPicker(ids: readonly string[]) {
  const normalized = [...new Set(ids)];
  if (!normalized.length) return;
  const version = account.epoch;
  itemIds.value = normalized;
  mode.value = "picker";
  errorText.value = "";
  failedRead.value = false;
  selected.value = initial.value = [];
  reading.value = true;
  try {
    await favorites.refresh();
    if (mode.value !== "picker" || account.epoch !== version) return;
    if (!bulk.value) {
      const id = normalized[0] ?? "";
      const defaults = favorites.collections
        .filter(
          (collection) =>
            collection.itemIds.includes(id) ||
            (!favorites.favoriteIds.has(id) && collection.id === "default"),
        )
        .map((item) => item.id);
      selected.value = [...defaults];
      initial.value = defaults;
    }
  } catch (error) {
    if (mode.value === "picker") {
      failedRead.value = true;
      errorText.value = "读取失败：" + errorMessage(error);
    }
  } finally {
    reading.value = false;
    await nextTick();
    if (mode.value === "picker")
      pickerOptions.value
        ?.querySelector("input")
        ?.focus({ preventScroll: true });
  }
}

async function submit() {
  if (processing.value || reading.value || !mode.value || nameBlank.value)
    return;
  const action = mode.value;
  const epoch = account.epoch;
  errorText.value = "";
  processing.value = true;
  try {
    if (action === "create") {
      if (
        await favorites.createCollection(
          newCollectionId.value,
          collectionName.value,
        )
      ) {
        if (pickerBack.value) {
          mode.value = "picker";
          errorText.value = "";
        } else open.value = false;
      }
    } else {
      if (bulk.value && !selected.value.length)
        throw new Error("请选择至少一个合集");
      if (
        await favorites.changeMembership(
          itemIds.value,
          selected.value,
          bulk.value,
        )
      ) {
        open.value = false;
        notify("收藏合集已保存");
      }
    }
  } catch (error) {
    if (epoch === account.epoch) errorText.value = errorMessage(error);
  } finally {
    processing.value = false;
  }
}

function cancel(dismiss: () => void) {
  if (mode.value === "create" && pickerBack.value && !processing.value) {
    mode.value = "picker";
    errorText.value = "";
  } else dismiss();
}

defineExpose({ showCreate, showPicker });
</script>

<template>
  <AppDialog
    v-if="mode"
    :key="mode"
    v-model="open"
    :title="mode === 'create' ? '新建收藏合集' : '收藏到合集'"
    form-action="/api/favorite-collections"
    :focus="mode === 'create' ? 'body' : undefined"
    :pending="processing"
    :dirty="dirty"
    @submit="submit"
  >
    <FormField
      v-if="mode === 'create'"
      v-model="collectionName"
      label="合集名称"
      name="collectionName"
      maxlength="40"
      autocomplete="off"
      autofocus
    />
    <p v-else-if="reading" role="status">正在读取收藏合集…</p>
    <template v-else-if="!failedRead">
      <p class="dialog-hint">
        {{
          bulk
            ? "将所选 " + itemIds.length + " 项添加到一个或多个合集。"
            : "可多选，取消全部勾选即取消收藏。"
        }}
      </p>
      <fieldset ref="pickerOptions" class="favorite-collection-options">
        <legend>选择合集</legend>
        <label v-for="collection in favorites.collections" :key="collection.id">
          <input
            v-model="selected"
            type="checkbox"
            name="collection"
            :value="collection.id"
            :disabled="processing"
          />
          <span>{{ collection.name }}</span>
        </label>
      </fieldset>
    </template>
    <StatusMessage :text="errorText" tone="error" />
    <template
      v-if="mode === 'create' || (!reading && !failedRead)"
      #actions="{ dismiss }"
    >
      <button
        v-if="mode === 'picker'"
        type="button"
        class="text-button dialog-leading"
        data-picker-create
        :disabled="processing"
        @click="showCreate(true)"
      >
        新建合集
      </button>
      <button type="button" :disabled="processing" @click="cancel(dismiss)">
        取消
      </button>
      <button type="submit" :disabled="processing || nameBlank">
        {{ mode === "create" ? "创建合集" : "保存收藏" }}
      </button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .favorite-collection-options label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-block-size: 40px;
    padding-block: 6px;
    font-size: var(--text-small);
    font-weight: 500;
    cursor: pointer;
  }
  .favorite-collection-options label + label {
    border-block-start: 1px solid var(--line);
  }
  .favorite-collection-options input {
    flex: none;
  }
}
</style>
