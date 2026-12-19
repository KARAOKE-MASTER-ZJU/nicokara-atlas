<script setup lang="ts">
import { computed, ref, useTemplateRef } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import TagInput from "@/components/ui/TagInput.vue";
import { normalizeTagList } from "@/domain/library/tag-list.ts";
import {
  categoryChoices,
  categoryUsage,
  deleteCategory,
  editCategory,
  mergeCategory,
  parentChoices,
} from "@/domain/library/edit-categories.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ id: string }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const source = edit.draft?.data;
const category = source?.categories.find((item) => item.id === props.id);
// 上级只能选自己和下级以外的分类；「顶层」用空字符串表示
const parents = source ? parentChoices(source, props.id) : [];
const mergeTargets = source
  ? categoryChoices(source).filter((item) => item.id !== props.id)
  : [];
const usage = source
  ? categoryUsage(source, props.id)
  : { categories: 0, songs: 0 };
const indent = (depth: number) => "　".repeat(depth);
const initialAliases = normalizeTagList(category?.aliases ?? []);
const open = ref(true),
  name = ref(category?.name ?? ""),
  parent = ref(category?.parentId ?? ""),
  aliases = ref<string[]>([...initialAliases]),
  aliasesDraft = ref(""),
  merge = ref(""),
  confirmDelete = ref(false),
  error = ref("");
const aliasesField = useTemplateRef("aliasesField");
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);
const dirty = computed(
  () =>
    name.value !== category?.name ||
    parent.value !== (category?.parentId ?? "") ||
    !sameList(aliases.value, initialAliases) ||
    !!aliasesDraft.value.trim() ||
    !!merge.value,
);

// 改名时名称不能为空；合并不用填名称
const nameBlank = computed(() => !merge.value && !name.value.trim());

function submit() {
  if (nameBlank.value) return;
  try {
    if (merge.value) {
      const target = merge.value;
      edit.change((next) => mergeCategory(next.data, props.id, target));
      ui.mergedCategory.value = { source: props.id, target };
      notify("分类已合并，歌曲已改挂，保存后生效");
    } else {
      if (aliasesField.value && !aliasesField.value.commit()) {
        error.value = "搜索别名单条最多 200 字，最多 50 项";
        aliasesField.value.focus();
        return;
      }
      edit.change((next) =>
        editCategory(next.data, props.id, {
          name: name.value,
          parentId: parent.value || null,
          aliases: normalizeTagList(aliases.value),
        }),
      );
    }
    ui.close();
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
function remove() {
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  try {
    edit.change((next) => deleteCategory(next.data, props.id));
    notify("分类已删除，保存后生效");
    ui.close();
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="编辑分类"
    form-action="#edit-category"
    :dirty="dirty"
    @dismiss="ui.close"
    @submit="submit"
  >
    <FormField
      v-model="name"
      label="分类名称"
      name="categoryName"
      maxlength="120"
      :disabled="!!merge"
    />
    <label class="dialog-field"
      >上级<select
        v-model="parent"
        name="categoryParent"
        data-category-parent
        :disabled="!!merge"
      >
        <option value="">（顶层）</option>
        <option v-for="option in parents" :key="option.id" :value="option.id">
          {{ indent(option.depth) + option.name }}
        </option>
      </select></label
    >
    <TagInput
      ref="aliasesField"
      v-model="aliases"
      v-model:draft="aliasesDraft"
      label="搜索别名"
      name="aliases"
      :disabled="!!merge"
    />
    <label class="dialog-field"
      >合并到<select v-model="merge" name="mergeInto" data-category-merge>
        <option value="">（不合并）</option>
        <option
          v-for="option in mergeTargets"
          :key="option.id"
          :value="option.id"
        >
          {{ indent(option.depth) + option.name }}
        </option>
      </select></label
    >
    <p v-if="merge" class="dialog-hint">
      歌曲改挂到所选分类，这个分类的名字和别名成为它的别名，下级也移过去，然后删除这个分类。
    </p>
    <p v-if="confirmDelete" class="dialog-hint" data-category-delete-hint>
      将删除 {{ usage.categories }} 个分类（含下级），{{ usage.songs }}
      首歌会去掉这些分类。再点一次「删除分类」确认。
    </p>
    <StatusMessage :text="error" tone="error" />
    <template #actions="{ dismiss }">
      <button
        type="button"
        class="text-button dialog-danger-action dialog-leading"
        data-category-delete
        @click="remove"
      >
        删除分类
      </button>
      <button type="button" @click="dismiss">取消</button>
      <button type="submit" :disabled="nameBlank">
        {{ merge ? "合并" : "应用修改" }}
      </button>
    </template>
  </AppDialog>
</template>
