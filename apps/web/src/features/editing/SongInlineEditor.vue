<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from "vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import TagInput from "@/components/ui/TagInput.vue";
import { errorMessage } from "@/services/api/http.ts";
import { categoryChoices } from "@/domain/library/edit-categories.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ closed: [] }>();
const edit = useEditingStore(),
  account = useAccountStore(),
  catalog = useCatalogStore(),
  ui = useEditingUi();
// 已有歌的曲名和演唱者只有受信任账号能改；这次编辑里新建、还没保存的歌照常能改
const identityLocked = computed(
  () =>
    !account.canCurate &&
    catalog.saved.songs.some((song) => song.id === props.id),
);
const state = computed(() =>
  edit.inline?.id === props.id ? edit.inline : null,
);
const error = ref("");
const form = useTemplateRef("form");
const artistsField = useTemplateRef("artistsField");
const aliasesField = useTemplateRef("aliasesField");
const songKeywordsField = useTemplateRef("songKeywordsField");
const videoKeywordsField = useTemplateRef("videoKeywordsField");
// 还没挂上的分类，按完整路径列出；选中后连同上级一起加上
const options = computed(() => {
  const data = edit.draft?.data;
  if (!data) return [];
  const assigned = new Set(
    data.songs.find((item) => item.id === props.id)?.categoryIds,
  );
  return categoryChoices(data).filter((item) => !assigned.has(item.id));
});
function openArtistAliases() {
  const current = state.value;
  if (!account.canCurate || current?.mode !== "name") return;
  ui.show({ kind: "artists", pinnedNames: [...current.values.artists] });
}
function close() {
  edit.closeInline();
  emit("closed");
}
// 必填项没填时「应用」不可点：歌名、要添加的分类；关键词可以留空
const blank = computed(() => {
  const current = state.value;
  if (current?.mode === "name") return !current.values.title.trim();
  if (current?.mode === "category") return !current.values.categoryId;
  return false;
});
function commitPendingTags() {
  const fields = [
    artistsField.value,
    aliasesField.value,
    songKeywordsField.value,
    videoKeywordsField.value,
  ];
  for (const field of fields) {
    if (field && !field.commit()) {
      error.value = "单条最多 200 字，最多 50 项";
      field.focus();
      return false;
    }
  }
  return true;
}
function apply() {
  if (blank.value) return;
  error.value = "";
  if (!commitPendingTags()) return;
  try {
    edit.applyInline();
    emit("closed");
  } catch (issue) {
    error.value = errorMessage(issue);
  }
}
onMounted(() =>
  form.value
    ?.querySelector<HTMLElement>("input:not([readonly]), select")
    ?.focus({ preventScroll: true }),
);
</script>

<template>
  <form
    v-if="state"
    ref="form"
    class="inline-editor"
    data-inline-editor
    @submit.prevent="apply"
    @keydown.esc.prevent.stop="close"
  >
    <template v-if="state.mode === 'name'">
      <div class="inline-editor-fields">
        <FormField
          v-model="state.values.title"
          label="歌名"
          name="songTitle"
          maxlength="300"
          :readonly="identityLocked"
        />
        <TagInput
          ref="artistsField"
          v-model="state.values.artists"
          label="演唱者"
          name="songArtists"
          sortable
          :readonly="identityLocked"
        >
          <template v-if="account.canCurate" #head-action>
            <button
              type="button"
              class="field-head-action"
              data-manage-artist-aliases
              @click="openArtistAliases"
            >
              管理别名
            </button>
          </template>
        </TagInput>
        <p v-if="identityLocked" class="locked-note">
          歌名和演唱者要受信任账号才能改
        </p>
        <TagInput
          ref="aliasesField"
          v-model="state.values.aliases"
          label="别名"
          name="songAliases"
        />
        <TagInput
          ref="songKeywordsField"
          v-model="state.values.keywords"
          label="关键词"
          name="songKeywords"
        />
      </div>
    </template>
    <div
      v-else-if="state.mode === 'keywords'"
      class="inline-editor-fields single-col"
    >
      <TagInput
        ref="videoKeywordsField"
        v-model="state.values.keywords"
        label="关键词"
        name="videoKeywords"
      />
    </div>
    <label v-else class="category-option"
      >添加分类<select v-model="state.values.categoryId" name="categoryId">
        <option value="">选择分类</option>
        <option v-for="option in options" :key="option.id" :value="option.id">
          {{ option.path }}
        </option>
      </select></label
    >
    <div class="inline-editor-actions">
      <StatusMessage :text="error" tone="error" />
      <button type="button" data-close-inline @click="close">取消</button>
      <button type="submit" class="primary-button" :disabled="blank">
        应用
      </button>
    </div>
  </form>
</template>

<style scoped>
@layer components {
  .inline-editor {
    display: grid;
    gap: 10px;
    padding: 12px 17px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }
  .inline-editor-fields {
    display: grid;
    gap: 9px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
  .inline-editor-fields.single-col {
    grid-template-columns: minmax(0, 1fr);
  }
  .category-option {
    display: grid;
    gap: 6px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .category-option > select {
    font-size: var(--text-body);
    font-weight: 400;
  }
  .inline-editor-actions {
    display: flex;
    justify-content: end;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
  }
  .inline-editor-actions > button {
    min-block-size: 36px;
  }
  .inline-editor-actions > .status-message {
    margin-inline-end: auto;
  }
  @media (max-width: 395px) {
    .inline-editor-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (pointer: coarse) {
    .category-option > select {
      font-size: 1rem;
    }
  }
  /* 普通账号不能改已有歌的歌名和演唱者：只读，灰底 */
  .inline-editor :deep(input[readonly]) {
    background: var(--subtle);
    color: var(--secondary);
  }
  .field-head-action {
    min-block-size: 0;
    padding: 0 2px;
    border: 0;
    background: transparent;
    color: var(--accent);
    font-size: 0.76rem;
    font-weight: 500;
    line-height: 1.4;
  }
  .field-head-action:hover {
    background: transparent;
    color: var(--accent-hover);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .locked-note {
    grid-column: 1 / -1;
    margin: -4px 0 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
}
</style>
