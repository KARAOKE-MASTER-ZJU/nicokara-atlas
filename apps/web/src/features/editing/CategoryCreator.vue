<script setup lang="ts">
import { ref } from "vue";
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
function create() {
  try {
    const category = edit.change((next) =>
      makeCategory(next.data, name.value, localId("c")),
    );
    name.value = "";
    emit("created", categoryFacet(category.id));
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
</script>

<template>
  <form class="category-creator" @submit.prevent="create">
    <input
      v-model="name"
      data-new-category
      placeholder="新分类名称"
      aria-label="新分类名称"
      maxlength="120"
      required
    />
    <button type="submit" data-create-category :disabled="edit.busy">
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
