<script setup lang="ts">
import { computed, ref } from "vue";
import AppDialog from "../../components/ui/AppDialog.vue";
import FormField from "../../components/ui/FormField.vue";
import StatusMessage from "../../components/ui/StatusMessage.vue";
import { placeTag } from "../../domain/catalog/facets.ts";
import { editTag, groupsIn } from "../../domain/library/edit-tags.ts";
import { useNotice } from "../../composables/notice.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ id: string }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const source = edit.draft?.data;
const tag = source?.tags.find((item) => item.id === props.id);
const placement =
  tag &&
  placeTag(
    tag,
    source?.tags.find((item) => item.id === "settings-sidebar-groups")
      ?.deletedGroups,
  );
const groupOptions =
  placement && source
    ? [...new Set([placement.group, ...groupsIn(source, placement.scope)])]
    : [];
const open = ref(true),
  name = ref(tag?.name ?? ""),
  group = ref(placement?.group ?? "");
const initialAliases = tag?.aliases?.join("\n") ?? "";
const aliases = ref(initialAliases),
  newGroup = ref(""),
  error = ref("");
const dirty = computed(
  () =>
    name.value !== tag?.name ||
    group.value !== placement?.group ||
    aliases.value !== initialAliases,
);
const newOption = "\u0000new-group";

function submit() {
  try {
    const target = edit.change((next) =>
      editTag(
        next.data,
        props.id,
        name.value,
        group.value === newOption ? newGroup.value.trim() : group.value,
        aliases.value
          .split(/\r?\n/)
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    );
    if (target) {
      ui.mergedTag.value = { source: props.id, target };
      notify("标签已合并，关联已迁移，保存后生效");
    }
    ui.close();
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="编辑标签"
    form-action="#edit-tag"
    :dirty="dirty"
    @dismiss="ui.close"
    @submit="submit"
  >
    <FormField
      v-model="name"
      label="标签文字"
      name="tagLabel"
      required
      maxlength="120"
    />
    <label class="dialog-field"
      >分组<select
        id="tagGroupSelect"
        v-model="group"
        name="sidebarGroup"
        aria-controls="tagNewGroup"
      >
        <option v-for="option in groupOptions" :key="option" :value="option">
          {{ option }}
        </option>
        <option :value="newOption">＋ 新建分组</option>
      </select></label
    >
    <FormField
      v-if="group === newOption"
      v-model="newGroup"
      label="新分组名称"
      name="newGroup"
      input-id="tagNewGroup"
      required
      maxlength="120"
      placeholder="输入新分组名称"
    />
    <label class="dialog-field"
      >搜索别名（每行一个）<textarea
        v-model="aliases"
        name="aliases"
        rows="3"
      ></textarea>
    </label>
    <StatusMessage :text="error" tone="error" />
    <template #actions="{ dismiss }">
      <button type="button" @click="dismiss">取消</button>
      <button type="submit">应用修改</button>
    </template>
  </AppDialog>
</template>
