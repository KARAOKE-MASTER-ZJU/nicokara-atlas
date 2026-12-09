<script setup lang="ts">
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import {
  deletionFor,
  deleteCatalogItems,
  excludeSongs,
} from "@/domain/library/edit-songs.ts";
import { batchCategories } from "@/domain/library/edit-categories.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useNotice } from "@/composables/notice.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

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
const edit = useEditingStore(),
  ui = useEditingUi(),
  account = useAccountStore(),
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
    notify(errorMessage(error), "error");
  }
}

/** 排除选中的歌（受信任账号）：用于导入进来的重复歌；可在审核页「已排除」里撤销 */
function exclude() {
  if (!edit.draft || !props.picks.length) return;
  try {
    const count = edit.change((next) => excludeSongs(next.data, props.picks));
    emit("clear");
    notify("已排除 " + count + " 首歌曲，保存后生效");
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}

function openCategories() {
  if (!edit.draft || !batchCategories(edit.draft.data, props.picks).length) {
    notify("所选歌曲没有分类");
    return;
  }
  ui.show({ kind: "batch-categories", picks: props.picks });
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
    <!-- 删除和排除要受信任账号（docs/redesign.md §7）；普通账号只看到移除分类 -->
    <button
      v-if="account.canCurate"
      type="button"
      data-batch-delete
      :disabled="edit.busy || !picks.length"
      @click="remove"
    >
      删除
    </button>
    <button
      type="button"
      data-batch-remove-categories
      :disabled="edit.busy || !picks.length"
      @click="openCategories"
    >
      移除分类
    </button>
    <button
      v-if="account.canCurate"
      type="button"
      data-batch-exclude
      :disabled="edit.busy || !songs"
      title="被排除的歌不在曲库中显示，也不会再被导入；可在审核页撤销"
      @click="exclude"
    >
      排除歌曲
    </button>
  </div>
</template>
