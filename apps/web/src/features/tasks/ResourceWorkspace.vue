<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
} from "vue";
import AtlasIcon from "../../components/ui/AtlasIcon.vue";
import FilterDrawer from "../../components/ui/FilterDrawer.vue";
import FilterPanel from "../../components/ui/FilterPanel.vue";
import SearchField from "../../components/ui/SearchField.vue";
import { useNotice } from "../../composables/notice.ts";
import type { Song } from "../../domain/catalog/model.ts";
import { resourceUnavailable } from "../../domain/catalog/resources.ts";
import { resourcesForSong } from "../../domain/tasks/selection.ts";
import type {
  TaskControl,
  TaskJob,
  TaskLane,
} from "../../domain/tasks/model.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useCatalogStore } from "../catalog/catalog-store.ts";
import ManualResourceForm from "./ManualResourceForm.vue";
import TaskProgressArea from "./TaskProgressArea.vue";
import TaskSongRow from "./TaskSongRow.vue";
import { useResourceWorkspace } from "./use-resource-workspace.ts";
import type { useTaskQueues } from "./use-task-queues.ts";

const props = defineProps<{
  active: boolean;
  queues: ReturnType<typeof useTaskQueues>;
}>();
const notify = useNotice(),
  catalog = useCatalogStore();
const list = useTemplateRef("list"),
  drawer = useTemplateRef("drawer"),
  manualButton = useTemplateRef("manualButton");
const media = window.matchMedia("(max-width: 960px)");
const narrow = ref(media.matches),
  drawerOpen = ref(false);
const manualTrack = shallowRef<Song>();
const manualVersions = computed(
  () => catalog.index.versionsBySong.get(manualTrack.value?.id ?? "") ?? [],
);
const queues = props.queues;
const { resource, checkJobs, vocalJobs, searchQueued } = queues;
const {
  query,
  tagQuery,
  dimension,
  filters,
  selection,
  expanded,
  onlySelected,
  targets,
  results,
  pageCount,
  currentPage,
  rows,
  counts,
  groups,
  chips,
  manualTarget,
  chooseTag,
  clearFilters,
  expand,
  chooseSong,
  chooseResource,
  chooseAll,
  clearSelection,
  nextPage,
} = useResourceWorkspace(
  () => catalog.index,
  () => {
    if (list.value) list.value.scrollTop = 0;
  },
);

function onMedia(event: MediaQueryListEvent) {
  narrow.value = event.matches;
}
onMounted(() => media.addEventListener("change", onMedia));
onBeforeUnmount(() => media.removeEventListener("change", onMedia));

function openDrawer(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLElement)
    void drawer.value?.open(event.currentTarget);
}
function openManual() {
  if (!manualTarget.value || queues.running("manual")) return;
  manualTrack.value = catalog.snapshot.tracks.find(
    (song) => song.id === manualTarget.value,
  );
}
function closeManual() {
  manualTrack.value = undefined;
  void nextTick(() => manualButton.value?.focus({ preventScroll: true }));
}

async function search(ids: readonly string[] = [...targets.value.songs]) {
  if (!ids.length) return;
  const current = resource.value?.id;
  const busy = searchQueued.value;
  try {
    const task = await queues.search(ids);
    if (task)
      notify(
        busy && current !== task.id
          ? "已加入队列，前面的任务结束后自动开始"
          : "搜索任务已提交",
      );
  } catch (error) {
    notify(errorMessage(error));
  }
}

async function check() {
  const ids = catalog.snapshot.videos
    .filter(
      (video) =>
        targets.value.resources.has(video.id) &&
        (!resourceUnavailable(video) ||
          video.resourceCheck?.reasonCode === "owner_only"),
    )
    .map((video) => video.id);
  if (!ids.length) {
    notify("所选资源已失效，暂无可检查的资源。");
    return;
  }
  try {
    const job = await queues.check(ids);
    if (job) notify("已提交 " + job.total + " 个资源，检查结果会自动保存。");
  } catch (error) {
    notify(errorMessage(error));
  }
}

async function vocal() {
  if (!targets.value.resources.size) return;
  try {
    const job = await queues.vocal([...targets.value.resources]);
    if (job)
      notify(
        "已提交 " +
          job.total +
          " 个资源。明确结果已标注 On/Off，不确定结果标为 待确认。",
      );
  } catch (error) {
    notify(errorMessage(error));
  }
}

async function control(lane: TaskLane, job: TaskJob, action: TaskControl) {
  try {
    await queues.control(lane, job, action);
  } catch (error) {
    notify(errorMessage(error));
  }
}
</script>

<template>
  <TaskProgressArea
    :resource="resource"
    :checks="checkJobs"
    :vocals="vocalJobs"
    :busy="queues.running"
    @control="control"
    @retry="search"
  />
  <div class="resource-workspace">
    <div class="filter-sidebar">
      <Teleport
        v-if="drawer?.panelHost"
        :to="drawer.panelHost"
        :disabled="!narrow"
      >
        <FilterPanel
          v-model="tagQuery"
          context="tasks"
          :dimension="dimension"
          :counts="counts"
          :groups="groups"
          :selected="filters"
          :in-drawer="narrow"
          @dimension="dimension = $event"
          @toggle="chooseTag"
          @clear="clearFilters"
        />
      </Teleport>
    </div>
    <section class="resource-song-panel" aria-label="任务曲目">
      <div class="resource-selection-bar">
        <div class="resource-selection-summary">
          <strong
            >已选 {{ selection.songs.size }} 首歌曲 ·
            {{ targets.resources.size }} 个资源</strong
          >
          <button
            type="button"
            class="text-button"
            data-resource-select-all
            @click="chooseAll"
          >
            全选结果
          </button>
          <button
            type="button"
            class="text-button"
            data-resource-clear
            @click="clearSelection"
          >
            清空选择
          </button>
        </div>
        <div class="task-action-buttons">
          <button
            type="button"
            ref="manualButton"
            data-task-manual-add
            :disabled="!manualTarget || queues.running('manual')"
            title="选中一首歌曲后可手动添加"
            @click="openManual"
          >
            手动添加
          </button>
          <button
            type="button"
            class="primary-button"
            data-resource-start
            :disabled="!targets.songs.size || queues.running('resource')"
            @click="search()"
          >
            {{
              queues.running("resource")
                ? "正在提交…"
                : searchQueued
                  ? "加入队列"
                  : "查找资源"
            }}
          </button>
          <button
            type="button"
            data-task-check
            :disabled="!targets.resources.size || queues.running('check')"
            @click="check"
          >
            {{ queues.running("check") ? "正在提交…" : "检查资源" }}
          </button>
          <button
            type="button"
            data-task-vocal
            :disabled="!targets.resources.size || queues.running('vocal')"
            @click="vocal"
          >
            {{ queues.running("vocal") ? "正在提交…" : "标注人声" }}
          </button>
        </div>
      </div>
      <div class="resource-toolbar">
        <button
          type="button"
          class="filter-trigger"
          data-open-filters="tasks"
          aria-controls="task-filter-drawer"
          :aria-expanded="drawerOpen"
          @click="openDrawer"
        >
          <AtlasIcon name="filter" />筛选{{
            chips.length ? " · " + chips.length : ""
          }}
        </button>
        <SearchField
          v-model="query"
          label="搜索歌名或资源标题"
          input-id="resource-search-query"
        />
        <label class="resource-selected-toggle"
          ><input
            v-model="onlySelected"
            type="checkbox"
            data-resource-only-selected
          />只看已选</label
        >
      </div>
      <div v-if="chips.length" class="selected-box" aria-label="已选筛选条件">
        <button
          v-for="chip in chips"
          :key="chip.id"
          type="button"
          class="filter-chip"
          :aria-label="'移除筛选：' + chip.name"
          @click="chooseTag(chip.id, false)"
        >
          {{ chip.name }} <span aria-hidden="true">×</span>
        </button>
        <button
          type="button"
          class="text-button"
          data-clear-filters
          @click="clearFilters"
        >
          清空
        </button>
      </div>
      <ManualResourceForm
        v-if="manualTrack"
        :key="manualTrack.id"
        :track="manualTrack"
        :versions="manualVersions"
        :target="manualTarget"
        :submit="queues.manual"
        @close="closeManual"
      />
      <div class="resource-list-heading">
        {{ results.length.toLocaleString("zh-CN") }} 首歌曲
      </div>
      <div ref="list" class="resource-song-list">
        <TaskSongRow
          v-for="{ song } in rows"
          :key="song.id"
          :song="song"
          :versions="catalog.index.versionsBySong.get(song.id) ?? []"
          :resources="resourcesForSong(catalog.index, song.id)"
          :tags="catalog.index.tags"
          :expanded="expanded.has(song.id)"
          :selected="selection.songs.has(song.id)"
          :selected-resources="targets.resources"
          @expand="expand(song.id)"
          @select="chooseSong(song.id, $event)"
          @select-resource="chooseResource"
        />
        <p v-if="!rows.length" class="empty-state">没有匹配的歌曲</p>
      </div>
      <nav
        v-if="pageCount > 1"
        class="resource-pagination"
        aria-label="任务曲目分页"
      >
        <span>{{ currentPage }} / {{ pageCount }} 页</span>
        <button
          type="button"
          :data-resource-page="currentPage - 1"
          :disabled="currentPage <= 1"
          @click="nextPage(currentPage - 1)"
        >
          上一页
        </button>
        <button
          type="button"
          :data-resource-page="currentPage + 1"
          :disabled="currentPage >= pageCount"
          @click="nextPage(currentPage + 1)"
        >
          下一页
        </button>
      </nav>
    </section>
    <FilterDrawer
      ref="drawer"
      drawer-id="task-filter-drawer"
      title="任务筛选"
      :enabled="active && narrow"
      :result-count="results.length"
      @expanded="drawerOpen = $event"
      @clear="clearFilters"
    />
  </div>
</template>

<style scoped>
@layer components {
  .resource-workspace {
    display: grid;
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
    gap: var(--panel-gap);
    align-items: start;
  }
  .filter-sidebar {
    position: sticky;
    inset-block-start: calc(var(--topbar-height) + 20px);
    min-inline-size: 0;
  }
  .resource-song-panel {
    min-inline-size: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .resource-selection-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    border-block-end: 1px solid var(--line);
    border-radius: var(--radius) var(--radius) 0 0;
    background: var(--subtle);
    padding: 14px 20px;
  }
  :is(.resource-selection-summary, .task-action-buttons) {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .resource-toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
    padding: 12px 20px;
  }
  .resource-toolbar .search-box {
    flex: 1;
  }
  .resource-selected-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    color: var(--secondary);
  }
  .selected-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
    padding: 0 20px 10px;
  }
  .filter-chip {
    min-block-size: 28px;
    max-inline-size: 100%;
    padding: 4px 10px;
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .resource-list-heading {
    padding: 6px 20px;
    border-block-end: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--text-small);
  }
  .resource-song-list {
    max-block-size: clamp(260px, 55svh, 540px);
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .resource-pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 10px;
    border-block-start: 1px solid var(--line);
  }
  .filter-trigger {
    display: none;
  }
  @media (max-width: 960px) {
    .resource-workspace {
      grid-template-columns: minmax(0, 1fr);
    }
    .filter-sidebar {
      display: none;
    }
    .resource-toolbar,
    .resource-list-heading {
      padding-inline: 14px;
    }
    .resource-selection-bar {
      padding: 14px;
    }
    .resource-selected-toggle {
      font-size: var(--text-small);
    }
    .filter-trigger {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-block-size: 40px;
      padding-inline: 14px;
      border-color: var(--field-line);
      font-size: var(--text-body);
      white-space: nowrap;
    }
  }
  @media (max-width: 390px) {
    .resource-toolbar .search-box {
      flex-basis: 60%;
    }
    .resource-selected-toggle {
      margin-inline-start: auto;
    }
  }
}
</style>
