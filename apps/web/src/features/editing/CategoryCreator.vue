<script setup lang="ts">
import { computed, ref, useTemplateRef } from "vue";
import { categoryFacet } from "@/domain/catalog/facets.ts";
import { localId } from "@/domain/library/document.ts";
import { makeCategory } from "@/domain/library/edit-categories.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";

// 新分类建在顶层，上级在编辑分类里选
const emit = defineEmits<{ created: [id: string] }>();
const edit = useEditingStore(),
  notify = useNotice();
const name = ref("");
const input = useTemplateRef("input");
// 没填名称时「新建」不可点，不用浏览器自带的必填提示
const blank = computed(() => !name.value.trim());
function create() {
  if (blank.value) return;
  try {
    const category = edit.change((next) =>
      makeCategory(next.data, name.value, localId("c")),
    );
    name.value = "";
    emit("created", categoryFacet(category.id));
    // 点「新建」建完后按钮会变成不可点，焦点放回输入框
    input.value?.focus();
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
</script>

<template>
  <form class="category-creator" @submit.prevent="create">
    <input
      ref="input"
      v-model="name"
      data-new-category
      placeholder="新分类名称"
      aria-label="新分类名称"
      maxlength="120"
    />
    <button type="submit" data-create-category :disabled="edit.busy || blank">
      新建
    </button>
  </form>
</template>

<style scoped>
@layer components {
  .category-creator {
    display: flex;
    gap: 6px;
  }
  .category-creator input {
    min-inline-size: 0;
  }
  .category-creator button {
    flex: none;
  }
}
</style>
