<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from "vue";
import FormField from "../../components/ui/FormField.vue";
import StatusMessage from "../../components/ui/StatusMessage.vue";
import { errorMessage } from "../../services/api/http.ts";
import { relatedTagIds } from "../../domain/library/edit-tags.ts";
import { useEditingStore } from "./editing-store.ts";

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ closed: [] }>();
const edit = useEditingStore();
const state = computed(() =>
  edit.inline?.id === props.id ? edit.inline : null,
);
const error = ref("");
const form = useTemplateRef("form");
const options = computed(() => {
  const data = edit.draft?.data;
  if (!data) return [];
  const assigned = new Set(
    relatedTagIds(
      data.tracks.find((item) => item.id === props.id),
      edit.index.versionsBySong.get(props.id) ?? [],
      edit.index.tags,
    ),
  );
  return data.tags
    .filter(
      (tag) =>
        tag.id !== "settings-sidebar-groups" &&
        !tag.mergedInto &&
        tag.scope !== "video" &&
        !tag.id.startsWith("performer-") &&
        !tag.id.startsWith("uploader-") &&
        !assigned.has(tag.id),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
});
function close() {
  edit.closeInline();
  emit("closed");
}
function apply() {
  if (!form.value?.reportValidity()) return;
  try {
    edit.applyInline();
    emit("closed");
  } catch (issue) {
    error.value = errorMessage(issue);
  }
}
onMounted(() =>
  form.value
    ?.querySelector<HTMLElement>("input, select")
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
          required
          maxlength="300"
        />
        <FormField
          v-for="(item, i) in state.values.performers"
          :key="item.id"
          v-model="item.name"
          :name="'performer' + i"
          label="歌手 / 乐队"
          required
          maxlength="120"
        />
        <FormField
          v-for="(item, i) in state.values.originals"
          :key="item.id"
          v-model="item.name"
          :name="'version' + i"
          :label="
            state.values.originals.length > 1
              ? '歌手（版本 ' + (i + 1) + '）'
              : '歌手'
          "
          maxlength="300"
        />
      </div>
      <label v-if="state.values.performers.length" class="sync-related-option">
        <input
          v-model="state.values.syncRelated"
          name="syncRelated"
          type="checkbox"
        />同步修改其他使用同一歌手标签的歌曲
      </label>
    </template>
    <label v-else class="tag-option"
      >添加标签<select v-model="state.values.tagId" name="tagId" required>
        <option value="">选择标签</option>
        <option v-for="tag in options" :key="tag.id" :value="tag.id">
          {{ tag.name }}
        </option>
      </select></label
    >
    <div class="inline-editor-actions">
      <StatusMessage :text="error" tone="error" />
      <button type="button" data-close-inline @click="close">取消</button>
      <button type="submit" class="primary-button">应用</button>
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
  }
  .sync-related-option {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .tag-option {
    display: grid;
    gap: 6px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .tag-option > select {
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
    .tag-option > select {
      font-size: 1rem;
    }
  }
}
</style>
