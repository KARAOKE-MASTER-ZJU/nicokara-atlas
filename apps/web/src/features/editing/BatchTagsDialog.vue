<script setup lang="ts">
import { ref } from "vue";
import AppDialog from "../../components/ui/AppDialog.vue";
import type { CatalogPick } from "../../domain/catalog/selection.ts";
import { batchTags, removeTags } from "../../domain/library/edit-tags.ts";
import { useNotice } from "../../composables/notice.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ picks: readonly CatalogPick[] }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const open = ref(true),
  ids = ref<string[]>([]);
const options = edit.draft ? batchTags(edit.draft.data, props.picks) : [];

function submit() {
  try {
    const changed = edit.change((next) =>
      removeTags(next.data, props.picks, ids.value),
    );
    ui.close();
    notify(
      changed
        ? "已从 " + changed + " 个条目移除标签，保存后生效"
        : "没有需要移除的标签",
    );
  } catch (error) {
    notify(errorMessage(error));
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="批量删除标签"
    focus="actions"
    protect
    @dismiss="ui.close"
  >
    <p>从所选歌曲及其资源，或单独选中的资源中移除标签。保存后生效。</p>
    <fieldset class="dialog-check-list">
      <legend>选择标签</legend>
      <label v-for="tag in options" :key="tag.id"
        ><input v-model="ids" type="checkbox" :value="tag.id" />{{
          tag.name
        }}</label
      >
    </fieldset>
    <template #actions="{ dismiss }">
      <button type="button" data-tag-cancel autofocus @click="dismiss">
        取消
      </button>
      <button
        type="button"
        class="primary-button"
        data-tag-remove
        :disabled="!ids.length"
        @click="submit"
      >
        移除所选标签
      </button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .dialog-check-list label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-block-size: 40px;
    padding-block: 6px;
    font-size: var(--text-small);
    font-weight: 500;
    cursor: pointer;
  }
  .dialog-check-list label + label {
    border-block-start: 1px solid var(--line);
  }
  .dialog-check-list input {
    flex: none;
  }
}
</style>
