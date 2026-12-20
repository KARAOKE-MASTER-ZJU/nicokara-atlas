<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import { songCredits } from "@/domain/catalog/credits.ts";
import type { Resource } from "@/domain/catalog/model.ts";
import type { CatalogResult } from "@/domain/catalog/search.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import {
  distinctPartTitle,
  preferredResource,
  resourceDisplayTitle,
  resourceUnavailable,
  safeResourceUrl,
  sortedResources,
} from "@/domain/catalog/resources.ts";
import { ktvEligible } from "@/domain/ktv/requests.ts";
import { openResource } from "@/services/browser/resource-actions.ts";
import BatchPickBox from "./BatchPickBox.vue";
import ResourceRow from "./ResourceRow.vue";
import SongInlineEditor from "@/features/editing/SongInlineEditor.vue";
import TrackEditCategories from "@/features/editing/TrackEditCategories.vue";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import { useFilterDrop } from "@/features/editing/use-filter-drop.ts";
import {
  createSongFromVideo,
  deletionFor,
  deleteCatalogItems,
} from "@/domain/library/edit-songs.ts";
import { localId } from "@/domain/library/document.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "./catalog-store.ts";
import { useSubmissionStore } from "@/features/submissions/submission-store.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";

const props = defineProps<{
  entry: CatalogResult;
  expanded: boolean;
  favorite: boolean;
  preferredId?: string;
  now: number;
  favoritePage: boolean;
  favoriteBusy: boolean;
  preferenceBusy: boolean;
  ordering: boolean;
  lifted: boolean;
  editing?: boolean;
  batch?: {
    picks: ReadonlyMap<string, CatalogPick>;
    positions: ReadonlyMap<string, number>;
  };
  ktv?: { activeId: string; rejected: ReadonlySet<string> };
}>();
const emit = defineEmits<{
  toggle: [id: string];
  copy: [text: string, complete: boolean];
  unavailable: [];
  favorite: [id: string];
  prefer: [id: string, resource: string];
  report: [resource: Resource];
  pick: [item: CatalogPick, checked: boolean];
  queueTrack: [id: string];
  queueVideo: [id: string];
}>();

const song = computed(() => props.entry.song);
const edit = useEditingStore(),
  notify = useNotice(),
  account = useAccountStore(),
  catalog = useCatalogStore(),
  submissions = useSubmissionStore();
const canFind = computed(
  () => account.canEdit && catalog.online && !song.value.unattached,
);
function makeSong() {
  try {
    edit.change((next) =>
      createSongFromVideo(next.data, song.value.id, localId("s")),
    );
    notify("已新建歌曲，请补充歌名和演唱者");
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
const article = useTemplateRef("article");
const drop = useFilterDrop("track", () => song.value.id);
const { highlighted } = drop;
// 资源关键词的行内编辑显示在资源行下面；未关联歌曲的资源卡片 id 与资源相同，这里要排除
const inline = computed(() =>
  props.editing &&
  edit.inline?.id === song.value.id &&
  edit.inline.mode !== "keywords"
    ? edit.inline.mode
    : null,
);
const resources = computed(() => sortedResources(props.entry.resources));
const usable = computed(() =>
  resources.value.filter((resource) => !resourceUnavailable(resource)),
);
const vocals = computed(() =>
  (["on", "off"] as const).filter((type) =>
    usable.value.some((resource) => resource.vocal === type),
  ),
);
const preferred = computed(() =>
  preferredResource(
    usable.value.filter((video) => !props.ktv?.rejected.has(video.id)),
    props.preferredId,
  ),
);
const preferredUrl = computed(() =>
  safeResourceUrl(preferred.value?.url ?? ""),
);
const canQueue = computed(() => ktvEligible(preferred.value));
const trackPick = computed(() => "track:" + song.value.id);
const credits = computed(() => songCredits(song.value, edit.index.categories));
const unattachedSource = computed(() => {
  if (!song.value.unattached) return null;
  const video = resources.value[0];
  if (!video) return null;
  const part = distinctPartTitle(video);
  return {
    page: video.page,
    partTitle: video.title.trim() ? part : "",
  };
});
const favoriteLabel = computed(() =>
  props.favoritePage
    ? "管理收藏合集"
    : props.favorite
      ? "取消收藏"
      : "收藏到默认收藏夹",
);

function pickFromRow(event: MouseEvent) {
  if (
    !props.batch ||
    (!props.editing && !usable.value.length) ||
    !(event.target instanceof Element) ||
    event.target.closest("button, a, input, label, .video-row")
  )
    return;
  emit(
    "pick",
    { kind: "track", id: song.value.id },
    !props.batch.picks.has(trackPick.value),
  );
}
// 点卡片头部的空白处也展开、收起资源；按钮、链接、批量选择、排序和选中文字时不动
function toggleFromHead(event: MouseEvent) {
  if (
    props.batch ||
    props.ordering ||
    !resources.value.length ||
    !(event.target instanceof Element) ||
    event.target.closest("button, a, input, label, select, textarea") ||
    window.getSelection()?.toString()
  )
    return;
  emit("toggle", song.value.id);
}
function deleteSong() {
  try {
    edit.change((next) => {
      deleteCatalogItems(
        next.data,
        deletionFor(next.data, [{ kind: "track", id: song.value.id }]),
      );
    });
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
let lastInline: "name" | "category" = "name";
function toggleEditor(mode: "name" | "category") {
  try {
    lastInline = mode;
    edit.toggleInline(song.value.id, mode);
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
function focusKeywordsTrigger(id: string) {
  document
    .querySelector<HTMLElement>(
      `[data-edit-video-keywords="${CSS.escape(id)}"]`,
    )
    ?.focus({ preventScroll: true });
}
function focusEditorTrigger() {
  const selector =
    lastInline === "name" ? "[data-edit-song-name]" : "[data-inline-category]";
  void nextTick(() =>
    article.value
      ?.querySelector<HTMLElement>(selector)
      ?.focus({ preventScroll: true }),
  );
}
</script>

<template>
  <article
    ref="article"
    class="track-card"
    :data-track-id="song.id"
    :data-drop-track="editing ? song.id : undefined"
    @click="pickFromRow"
    @dragover="drop.over"
    @dragleave="drop.leave"
    @drop="drop.drop"
    :class="{
      'favorite-order-card': ordering,
      'order-lifted': lifted,
      'batch-selectable': batch,
      'batch-selected': batch?.picks.has(trackPick),
      'drag-over': editing && highlighted,
    }"
  >
    <slot name="order" />
    <header class="track-head" @click="toggleFromHead">
      <div class="track-info">
        <h2>
          <a
            v-if="preferredUrl && !ordering && !editing"
            class="song-play-link"
            :href="preferredUrl"
            target="_blank"
            rel="noopener noreferrer"
            title="播放优先资源"
            @click="openResource"
            >{{ song.title }}</a
          >
          <template v-else>{{ song.title }}</template>
        </h2>
        <div v-if="song.unattached" class="track-meta track-unattached-meta">
          <span class="mini-tag unattached-tag">未关联歌曲</span>
          <template v-if="unattachedSource && unattachedSource.page > 1">
            <span class="meta-sep" aria-hidden="true">·</span>
            <span class="part-num">P{{ unattachedSource.page }}</span>
          </template>
          <template v-if="unattachedSource?.partTitle">
            <span class="meta-sep" aria-hidden="true">·</span>
            <span class="unattached-part" :title="unattachedSource.partTitle">{{
              unattachedSource.partTitle
            }}</span>
          </template>
        </div>
        <div v-else class="track-meta">
          <span
            v-if="credits.short"
            class="track-performers-inline"
            :title="credits.full"
            ><template
              v-for="(name, index) in credits.performers"
              :key="name + ':' + index"
              >{{ name
              }}<template v-if="index < credits.performers.length - 1"
                >&nbsp;/
              </template></template
            ><template v-if="credits.more">&nbsp;等</template
            ><template v-if="credits.performers.length && credits.series"
              >&nbsp;· </template
            >{{ credits.series }}</span
          >
        </div>
        <TrackEditCategories
          v-if="editing && !song.unattached"
          :song="song"
          @toggle="toggleEditor('category')"
        />
      </div>
      <div class="track-actions">
        <div class="track-stats">
          <span
            v-if="vocals.length && !editing"
            class="row-vocals"
            :aria-label="
              vocals
                .map((type) => (type === 'on' ? 'On Vocal' : 'Off Vocal'))
                .join(' / ')
            "
          >
            <template v-for="(vocal, index) in vocals" :key="vocal"
              ><span v-if="index"> / </span
              ><span :class="'vocal-' + vocal">{{
                vocal === "on" ? "On" : "Off"
              }}</span></template
            >
          </span>
          <span class="resource-count">{{ usable.length }} 个资源</span>
        </div>
        <div class="track-buttons">
          <template v-if="editing">
            <button
              v-if="song.unattached"
              type="button"
              class="text-button"
              :data-make-song="song.id"
              :disabled="edit.busy"
              @click="makeSong"
            >
              新建为歌曲
            </button>
            <button
              v-else
              type="button"
              class="icon-button song-action-icon"
              :data-edit-song-name="song.id"
              aria-label="修改歌名与歌手"
              title="修改歌名与歌手"
              :aria-expanded="inline === 'name'"
              :disabled="edit.busy"
              @click="toggleEditor('name')"
            >
              <AtlasIcon name="edit" />
            </button>
            <button
              v-if="account.canCurate"
              type="button"
              class="icon-button song-action-icon song-delete"
              :data-delete-track="song.id"
              aria-label="删除歌曲"
              title="删除歌曲"
              :disabled="edit.busy"
              @click="deleteSong"
            >
              <AtlasIcon name="trash" />
            </button>
          </template>
          <template v-else>
            <button
              v-if="ktv && !batch && canQueue && preferred"
              type="button"
              class="icon-button song-action-icon ktv-song-button"
              :data-ktv-video="preferred.id"
              :data-ktv-track="song.id"
              :aria-label="'点歌：' + resourceDisplayTitle(preferred)"
              title="点歌"
              :disabled="ktv.activeId === preferred.id"
              @click="emit('queueTrack', song.id)"
            >
              <AtlasIcon name="mic" />
            </button>
            <button
              v-else-if="!ktv && preferredUrl"
              type="button"
              class="icon-button song-action-icon"
              aria-label="复制优先资源链接"
              title="复制优先资源链接"
              @click="emit('copy', preferredUrl, false)"
            >
              <AtlasIcon name="copy" />
            </button>
            <button
              v-if="canFind && !ordering && !batch"
              type="button"
              class="icon-button song-action-icon"
              :data-find-resources="song.id"
              aria-label="为这首歌找资源"
              title="为这首歌找资源"
              @click="submissions.openAdd(song)"
            >
              <AtlasIcon name="search" />
            </button>
            <button
              v-if="!ordering"
              type="button"
              class="icon-button song-action-icon"
              :class="{ liked: favorite }"
              :data-fav="song.id"
              :aria-pressed="favorite"
              :title="favoriteLabel"
              :aria-label="favoriteLabel"
              :disabled="favoriteBusy"
              @click="emit('favorite', song.id)"
            >
              <AtlasIcon name="heart" />
            </button>
          </template>
          <span
            v-if="editing"
            class="track-toggle-divider"
            aria-hidden="true"
          />
          <button
            type="button"
            class="icon-button song-action-icon resource-toggle"
            :data-toggle-resources="song.id"
            :disabled="!resources.length"
            :aria-expanded="expanded"
            :aria-label="expanded ? '收起资源' : '展开资源'"
            @click="emit('toggle', song.id)"
          >
            <AtlasIcon name="chevron" />
          </button>
        </div>
      </div>
      <BatchPickBox
        v-if="batch"
        :label="'选择歌曲 ' + song.title"
        :id="song.id"
        kind="track"
        :checked="batch.picks.has(trackPick)"
        :position="batch.positions.get(trackPick)"
        :disabled="!editing && !usable.length"
        @check="(value) => emit('pick', { kind: 'track', id: song.id }, value)"
      />
    </header>
    <SongInlineEditor
      v-if="inline"
      :key="inline"
      :id="song.id"
      @closed="focusEditorTrigger"
    />
    <div v-if="expanded" class="video-list">
      <template v-for="resource in resources" :key="resource.id">
        <ResourceRow
          :resource="resource"
          :preferred="preferredId === resource.id"
          :preferable="!song.unattached"
          :track-id="song.id"
          :preference-busy="preferenceBusy"
          :ktv="ktv"
          :batch="batch"
          :editing="editing"
          @copy="(text, complete) => emit('copy', text, complete)"
          @prefer="emit('prefer', song.id, resource.id)"
          @report="emit('report', resource)"
          @pick="
            (value) => emit('pick', { kind: 'video', id: resource.id }, value)
          "
          @queue="emit('queueVideo', resource.id)"
          @unavailable="emit('unavailable')"
        />
        <SongInlineEditor
          v-if="
            editing &&
            edit.inline?.mode === 'keywords' &&
            edit.inline.id === resource.id
          "
          :id="resource.id"
          @closed="focusKeywordsTrigger(resource.id)"
        />
      </template>
    </div>
  </article>
</template>

<style scoped>
@layer components {
  .track-card + .track-card {
    border-block-start: 1px solid var(--line);
  }
  .track-card.drag-over {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
    background: var(--accent-soft);
  }
  .song-delete {
    color: var(--muted);
  }
  .song-delete:hover:not(:disabled) {
    color: var(--danger);
    background: var(--danger-soft);
  }
  .track-toggle-divider {
    flex: none;
    inline-size: 1px;
    block-size: 18px;
    margin-inline: 6px;
    background: var(--line);
  }
  .favorite-order-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
  }
  .favorite-order-card .video-list {
    grid-column: 1 / -1;
  }
  .order-lifted {
    position: relative;
    z-index: 20;
    background: var(--surface);
    box-shadow: var(--shadow);
  }
  @media (prefers-reduced-motion: no-preference) {
    .order-lifted {
      scale: 1.015;
    }
  }
  .track-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 14px;
    padding: 12px 20px;
  }
  .track-card:not(.batch-selectable, .favorite-order-card)
    .track-head:has(.resource-toggle:enabled) {
    cursor: pointer;
  }
  .track-head:hover,
  .track-head:has(.resource-toggle[aria-expanded="true"]) {
    background: var(--subtle);
  }
  .batch-selectable .track-head {
    grid-template-columns: minmax(0, 1fr) auto auto;
  }
  .batch-selected,
  .batch-selected .track-head {
    background: var(--accent-soft);
  }
  .track-info {
    min-inline-size: 0;
  }
  .track-info h2 {
    font-weight: 600;
    line-height: 1.5;
  }
  :is(.track-info h2, .track-performers-inline) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track-meta {
    margin-block-start: 2px;
  }
  .song-play-link {
    color: inherit;
    text-decoration: none;
  }
  .song-play-link:hover {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .track-performers-inline {
    display: block;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .track-unattached-meta {
    display: flex;
    align-items: baseline;
    min-inline-size: 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .track-unattached-meta .unattached-tag {
    flex: none;
  }
  .track-unattached-meta .meta-sep {
    flex: none;
    margin-inline: 5px;
    color: var(--muted);
  }
  .track-unattached-meta .part-num {
    flex: none;
  }
  .track-unattached-meta .unattached-part {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track-actions,
  .track-stats,
  .track-buttons {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .track-buttons {
    gap: 4px;
    justify-content: end;
    min-inline-size: calc(3 * 34px + 2 * 4px);
  }
  .resource-count,
  .row-vocals {
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .resource-count {
    min-inline-size: 68px;
    color: var(--muted);
    text-align: end;
  }
  .resource-toggle[aria-expanded="true"] {
    color: var(--accent);
  }
  .resource-toggle[aria-expanded="true"] svg {
    transform: rotate(180deg);
  }
  .song-action-icon.liked {
    color: var(--accent);
  }
  .song-action-icon.liked svg {
    fill: currentColor;
  }
  .video-list {
    position: relative;
    padding: 6px 20px 10px 32px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }
  .video-list::before {
    content: "";
    position: absolute;
    inset-block: 10px;
    inset-inline-start: 20px;
    inline-size: 2px;
    border-radius: 2px;
    background: var(--accent-border);
    pointer-events: none;
  }
  .batch-selectable .video-list {
    padding-inline: 0;
  }

  @media (max-width: 960px) {
    .track-head {
      padding: 12px 14px;
      gap: 10px;
    }
    .track-stats {
      display: none;
    }
    .track-buttons {
      min-inline-size: 0;
    }
    .video-list {
      padding-inline: 24px 14px;
    }
    .video-list::before {
      inset-inline-start: 14px;
    }
  }
}
</style>
