<script setup lang="ts">
import { ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import {
  batchCategories,
  removeCategories,
} from "@/domain/library/edit-categories.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ picks: readonly CatalogPick[] }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const open = ref(true),
  ids = ref<string[]>([]);
const options = edit.draft ? batchCategories(edit.draft.data, props.picks) : [];

function submit() {
  try {
    const changed = edit.change((next) =>
      removeCategories(next.data, props.picks, ids.value),
    );
    ui.close();
    notify(
      changed
        ? "已从 " + changed + " 首歌移除分类，保存后生效"
        : "没有需要移除的分类",
    );
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="批量移除分类"
    focus="actions"
    protect
    @dismiss="ui.close"
  >
    <p>从所选歌曲移除分类（只移除勾选的，上级和下级不受影响）。保存后生效。</p>
    <fieldset class="dialog-check-list">
      <legend>选择分类</legend>
      <label v-for="option in options" :key="option.id"
        ><input v-model="ids" type="checkbox" :value="option.id" />{{
          option.path
        }}</label
      >
    </fieldset>
    <template #actions="{ dismiss }">
      <button type="button" data-category-cancel autofocus @click="dismiss">
        取消
      </button>
      <button
        type="button"
        class="primary-button"
        data-category-remove
        :disabled="!ids.length"
        @click="submit"
      >
        移除所选分类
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
