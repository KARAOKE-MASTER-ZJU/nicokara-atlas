<script setup lang="ts">
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import {
  deletionFor,
  deleteCatalogItems,
  reviewVideos,
} from "@/domain/library/edit-songs.ts";
import { batchTags } from "@/domain/library/edit-tags.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useNotice } from "@/composables/notice.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";
import { useAccountStore } from "@/features/account/account-store.ts";

const props = defineProps<{
  picks: readonly CatalogPick[];
  songs: number;
  videos: number;
}>();
const emit = defineEmits<{
  allSongs: [];
  allResources: [];
  pageSongs: [];
  pageResources: [];
  clear: [];
}>();
const account = useAccountStore();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();

function remove() {
  const state = edit.draft;
  if (!state || !props.picks.length) return;
  const groups = deletionFor(state.data, props.picks);
  const summary = [
    groups.songs.size ? groups.songs.size + " 首歌曲" : "",
    groups.videos.size ? groups.videos.size + " 个资源" : "",
  ]
    .filter(Boolean)
    .join("及");
  if (
    !summary ||
    !window.confirm(
      "删除所选 " +
        summary +
        "？删除歌曲会一并删除其全部资源。点击“保存”后同步，点击“取消”可恢复。",
    )
  )
    return;
  try {
    edit.change((next) => {
      deleteCatalogItems(next.data, groups);
    });
    emit("clear");
    notify("已删除 " + summary + "，保存后生效");
  } catch (error) {
    notify(errorMessage(error));
  }
}

function review(value: "reviewed" | "rejected") {
  try {
    const changed = edit.change((next) =>
      reviewVideos(next.data, props.picks, value),
    );
    notify(
      changed
        ? (value === "reviewed" ? "已通过 " : "已拒绝 ") +
            changed +
            " 个资源，保存后生效"
        : "所选资源已经是这个状态",
    );
  } catch (error) {
    notify(errorMessage(error));
  }
}

function openTags() {
  if (!edit.draft || !batchTags(edit.draft.data, props.picks).length) {
    notify("所选条目没有可删除的标签");
    return;
  }
  ui.show({ kind: "batch-tags", picks: props.picks });
}
</script>

<template>
  <div class="batch-export-bar">
    <div class="batch-export-summary">
      <strong data-batch-count
        >已选 {{ songs }} 首歌曲 · {{ videos }} 个资源</strong
      >
      <button type="button" data-batch-select-all @click="emit('allSongs')">
        选择所有歌曲
      </button>
      <button
        type="button"
        data-batch-select-all-resources
        @click="emit('allResources')"
      >
        选择所有资源
      </button>
      <button type="button" data-batch-all @click="emit('pageSongs')">
        全选本页歌曲
      </button>
      <button type="button" data-batch-resources @click="emit('pageResources')">
        全选本页资源
      </button>
      <button type="button" data-batch-clear @click="emit('clear')">
        清空选择
      </button>
    </div>
    <button
      v-if="account.isAdmin"
      type="button"
      data-batch-approve
      :disabled="edit.busy || !picks.length"
      @click="review('reviewed')"
    >
      通过审核
    </button>
    <button
      v-if="account.isAdmin"
      type="button"
      data-batch-reject
      :disabled="edit.busy || !picks.length"
      @click="review('rejected')"
    >
      拒绝
    </button>
    <button
      type="button"
      data-batch-delete
      :disabled="edit.busy || !picks.length"
      @click="remove"
    >
      删除
    </button>
    <button
      type="button"
      data-batch-delete-tags
      :disabled="edit.busy || !picks.length"
      @click="openTags"
    >
      删除标签
    </button>
  </div>
</template>
