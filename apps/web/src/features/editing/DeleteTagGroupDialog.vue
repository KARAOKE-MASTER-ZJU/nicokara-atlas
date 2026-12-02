<script setup lang="ts">
import { ref } from "vue";
import AppDialog from "../../components/ui/AppDialog.vue";
import StatusMessage from "../../components/ui/StatusMessage.vue";
import type { SidebarScope } from "../../domain/catalog/model.ts";
import {
  deleteTagGroup,
  groupMembers,
  groupsIn,
} from "../../domain/library/edit-tags.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ scope: SidebarScope; name: string }>();
const edit = useEditingStore(),
  ui = useEditingUi();
const source = edit.draft?.data;
const memberCount = source
  ? groupMembers(source, props.scope, props.name).length
  : 0;
const options = [
  ...new Set([
    ...(source ? groupsIn(source, props.scope) : []),
    "其他标签",
    "未分组",
  ]),
].filter((item) => item !== props.name);
const destination = ref(options[0] ?? "");
const open = ref(true),
  error = ref("");

function submit() {
  try {
    edit.change((next) =>
      deleteTagGroup(next.data, props.scope, props.name, destination.value),
    );
    ui.close();
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="删除分组"
    form-action="#delete-tag-group"
    protect
    focus="actions"
    @dismiss="ui.close"
    @submit="submit"
  >
    <p>
      删除「{{ name }}」，保留其中的
      {{ memberCount }} 个标签及其关联。保存后生效。
    </p>
    <label v-if="memberCount" class="dialog-field"
      >标签移至<select v-model="destination" name="destination" required>
        <option v-for="option in options" :key="option" :value="option">
          {{ option }}
        </option>
      </select></label
    >
    <StatusMessage :text="error" tone="error" />
    <template #actions="{ dismiss }">
      <button type="button" data-cancel-group-delete autofocus @click="dismiss">
        取消
      </button>
      <button type="submit">删除分组</button>
    </template>
  </AppDialog>
</template>
