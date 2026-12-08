<script setup lang="ts">
import { computed, ref, watch } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import {
  moveResource,
  searchMoveTargets,
} from "@/domain/library/move-resource.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ id: string }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const open = ref(true),
  search = ref(""),
  track = ref(""),
  error = ref("");
// 空字符串表示「取下，不挂到任何歌曲」
const detach = "__detach__";
const data = computed(() => edit.draft?.data);
const video = computed(() =>
  data.value?.videos.find((item) => item.id === props.id),
);
const candidates = computed(() =>
  data.value && video.value
    ? searchMoveTargets(data.value, video.value.songId, search.value)
    : [],
);
watch(search, () => {
  track.value = "";
  error.value = "";
});

function submit() {
  // 没选目标歌曲时「移动」不可点
  if (!track.value) return;
  try {
    const target = track.value === detach ? null : track.value;
    const song = edit.change((next) =>
      moveResource(next.data, props.id, target),
    );
    ui.close();
    notify(
      song
        ? "已移动到「" + song.title + "」，请保存编辑。"
        : "已解除关联，请保存编辑。",
    );
  } catch (failure) {
    error.value = errorMessage(failure);
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="移动资源到其他歌曲"
    form-action="#move-resource"
    focus="body"
    :dirty="Boolean(track)"
    data-resource-move-dialog
    @dismiss="ui.close"
    @submit="submit"
  >
    <p class="dialog-hint">{{ video?.title }}</p>
    <FormField
      v-model="search"
      label="搜索目标歌曲"
      name="targetSearch"
      input-id="resource-move-search"
      type="search"
      placeholder="输入歌名、别名或演唱者"
      autocomplete="off"
      autofocus
    />
    <label class="dialog-field"
      >目标歌曲<select
        id="resource-move-track"
        v-model="track"
        aria-describedby="resource-move-count"
        name="track"
      >
        <option value="">请选择目标歌曲</option>
        <option v-if="video?.songId" :value="detach">
          解除关联，不归入任何歌曲
        </option>
        <option
          v-for="option in candidates.slice(0, 50)"
          :key="option.id"
          :value="option.id"
        >
          {{ option.label }}
        </option>
      </select></label
    >
    <small id="resource-move-count" class="dialog-hint">{{
      candidates.length > 50
        ? "共 " + candidates.length + " 首，显示前 50 首，请搜索缩小范围。"
        : candidates.length + " 首可选歌曲"
    }}</small>
    <p class="dialog-hint">保留资源链接、标签和备注。保存编辑后生效。</p>
    <StatusMessage :text="error" data-resource-move-error tone="error" />
    <template #actions="{ dismiss }">
      <button type="button" data-resource-move-cancel @click="dismiss">
        取消
      </button>
      <button type="submit" :disabled="!track">移动到目标歌曲</button>
    </template>
  </AppDialog>
</template>
