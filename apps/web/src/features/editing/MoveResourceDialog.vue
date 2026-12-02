<script setup lang="ts">
import { computed, ref, watch } from "vue";
import AppDialog from "../../components/ui/AppDialog.vue";
import FormField from "../../components/ui/FormField.vue";
import StatusMessage from "../../components/ui/StatusMessage.vue";
import {
  moveResource,
  searchMoveTargets,
} from "../../domain/library/move-resource.ts";
import { useNotice } from "../../composables/notice.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ id: string }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
const open = ref(true),
  search = ref(""),
  track = ref(""),
  original = ref(""),
  error = ref("");
const data = computed(() => edit.draft?.data);
const video = computed(() =>
  data.value?.videos.find((item) => item.id === props.id),
);
const source = computed(() =>
  data.value?.versions.find((item) => item.id === video.value?.songVersionId),
);
const candidates = computed(() =>
  data.value && source.value
    ? searchMoveTargets(data.value, source.value.trackId, search.value)
    : [],
);
const originals = computed(
  () =>
    data.value?.versions.filter((item) => item.trackId === track.value) ?? [],
);
watch(search, () => {
  track.value = "";
  original.value = "";
  error.value = "";
});
watch(track, () => {
  error.value = "";
  original.value =
    originals.value.length === 1 ? (originals.value[0]?.id ?? "") : "";
});

function submit() {
  try {
    const selected = edit.change((next) =>
      moveResource(next.data, props.id, track.value, original.value, () =>
        crypto.randomUUID(),
      ),
    );
    ui.close();
    notify(
      "已移动到「" +
        selected.track.title +
        "」· " +
        selected.version.displayName +
        "，请保存编辑。",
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
      placeholder="输入歌名、别名或原唱"
      autocomplete="off"
      autofocus
    />
    <label class="dialog-field"
      >目标歌曲<select
        id="resource-move-track"
        v-model="track"
        aria-describedby="resource-move-count"
        name="track"
        required
      >
        <option value="">请选择目标歌曲</option>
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
    <label class="dialog-field"
      >目标原唱<select
        id="resource-move-version"
        v-model="original"
        name="original"
        :required="!!originals.length"
        :disabled="!track"
      >
        <option v-if="!track" value="">请先选择歌曲</option>
        <option v-else-if="!originals.length" value="">
          沿用当前原唱：{{ source?.displayName || "待确认原唱" }}
        </option>
        <option v-else-if="originals.length > 1" value="">
          请选择目标原唱
        </option>
        <option v-for="option in originals" :key="option.id" :value="option.id">
          {{ option.displayName }}
        </option>
      </select></label
    >
    <p class="dialog-hint">保留资源链接、标签、备注和收藏。保存编辑后生效。</p>
    <StatusMessage :text="error" data-resource-move-error tone="error" />
    <template #actions="{ dismiss }">
      <button type="button" data-resource-move-cancel @click="dismiss">
        取消
      </button>
      <button type="submit">移动到目标歌曲</button>
    </template>
  </AppDialog>
</template>
