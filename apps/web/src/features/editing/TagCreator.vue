<script setup lang="ts">
import { ref } from "vue";
import { localId } from "@/domain/library/document.ts";
import { makeTag } from "@/domain/library/edit-tags.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";

const emit = defineEmits<{ created: [id: string] }>();
const edit = useEditingStore(),
  notify = useNotice();
const name = ref("");
function create() {
  try {
    const tag = edit.change((next) =>
      makeTag(next.data, name.value, localId("c")),
    );
    name.value = "";
    emit("created", tag.id);
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
</script>

<template>
  <form class="custom-tag-creator" @submit.prevent="create">
    <input
      v-model="name"
      data-new-custom-tag
      placeholder="新分类名称"
      aria-label="新分类名称"
      maxlength="120"
      required
    />
    <button type="submit" data-create-custom-tag :disabled="edit.busy">
      新建
    </button>
  </form>
</template>

<style scoped>
@layer components {
  .custom-tag-creator {
    display: flex;
    gap: 6px;
  }
  .custom-tag-creator input {
    min-inline-size: 0;
  }
  .custom-tag-creator button {
    flex: none;
  }
}
</style>
