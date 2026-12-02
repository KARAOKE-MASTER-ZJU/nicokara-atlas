<script setup lang="ts">
import { computed } from "vue";
import { songCredits } from "../../domain/catalog/credits.ts";
import type {
  Resource,
  Song,
  SongVersion,
  Tag,
} from "../../domain/catalog/model.ts";
import {
  resourceUnavailable,
  safeResourceUrl,
} from "../../domain/catalog/resources.ts";
import { openResource } from "../../services/browser/resource-actions.ts";

const props = defineProps<{
  song: Song;
  versions: readonly SongVersion[];
  resources: readonly Resource[];
  tags: ReadonlyMap<string, Tag>;
  expanded: boolean;
  selected: boolean;
  selectedResources: ReadonlySet<string>;
}>();
const emit = defineEmits<{
  expand: [];
  select: [checked: boolean];
  selectResource: [resource: string, checked: boolean];
}>();
const credits = computed(() =>
  songCredits(props.song, props.versions, props.tags),
);
const checked = (event: Event) =>
  event.target instanceof HTMLInputElement && event.target.checked;
const metadata = (resource: Resource) =>
  [
    resource.uploader || "UP 主未知",
    resource.duration,
    resourceUnavailable(resource) ? "资源不可用" : "",
  ]
    .filter(Boolean)
    .join(" · ");
</script>

<template>
  <article class="task-song">
    <div class="task-song-heading">
      <label class="resource-song-row">
        <input
          type="checkbox"
          :data-resource-track="song.id"
          :checked="selected"
          @change="emit('select', checked($event))"
        />
        <span
          ><strong>{{ song.title }}</strong
          ><small
            class="track-performers-inline"
            :title="credits.full || undefined"
            >{{ credits.short || "歌手待确认" }}</small
          ></span
        >
      </label>
      <span class="resource-count">{{ resources.length }} 个资源</span>
      <button
        type="button"
        :data-task-expand="song.id"
        :aria-expanded="expanded"
        :aria-label="
          (expanded ? '收起' : '展开') +
          ' ' +
          song.title +
          ' 的 ' +
          resources.length +
          ' 个资源'
        "
        :disabled="!resources.length"
        @click="emit('expand')"
      >
        <span class="wide-label">{{ expanded ? "收起资源" : "查看资源" }}</span
        ><span class="narrow-label"
          >{{ expanded ? "收起" : "展开" }} {{ resources.length }} 个资源</span
        >
      </button>
    </div>
    <div v-if="expanded" class="task-video-list">
      <label
        v-for="resource in resources"
        :key="resource.id"
        class="task-video-row"
      >
        <input
          type="checkbox"
          :data-task-video="resource.id"
          :checked="selectedResources.has(resource.id)"
          @change="emit('selectResource', resource.id, checked($event))"
        />
        <span
          ><strong>{{ resource.title }}</strong
          ><small>{{ metadata(resource) }}</small></span
        >
        <a
          v-if="safeResourceUrl(resource.url)"
          :href="safeResourceUrl(resource.url)"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="'打开资源：' + resource.title"
          @click="openResource"
          >查看</a
        >
      </label>
    </div>
  </article>
</template>

<style scoped>
@layer components {
  .task-song + .task-song {
    border-block-start: 1px solid var(--line);
  }
  .task-song-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 14px;
    padding-inline-end: 20px;
  }
  .task-song-heading:hover {
    background: var(--subtle);
  }
  .task-song-heading:has(input:checked) {
    background: var(--accent-soft);
  }
  :is(.resource-song-row, .task-video-row) {
    display: flex;
    align-items: center;
    gap: 9px;
    cursor: pointer;
    min-inline-size: 0;
  }
  .resource-song-row {
    gap: 12px;
    padding: 12px 0 12px 20px;
  }
  .resource-song-row strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-title);
    font-weight: 600;
  }
  :is(.resource-song-row, .task-video-row) > span {
    display: grid;
    min-inline-size: 0;
    gap: 1px;
  }
  :is(.resource-song-row, .task-video-row) input {
    flex: none;
  }
  :is(.resource-song-row, .task-video-row) small {
    color: var(--muted);
  }
  .resource-count {
    color: var(--muted);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .track-performers-inline {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .task-video-list {
    border-block-start: 1px solid var(--line);
    padding-inline: 24px 14px;
    background: var(--subtle);
  }
  .task-video-row {
    padding-block: 8px;
  }
  .task-video-row + .task-video-row {
    border-block-start: 1px solid var(--line);
  }
  .task-video-row > span {
    overflow-wrap: anywhere;
  }
  .task-video-row > a {
    margin-inline-start: auto;
    flex: none;
  }
  .narrow-label {
    display: none;
  }
  @media (max-width: 960px) {
    .wide-label {
      display: none;
    }
    .narrow-label {
      display: inline;
      white-space: nowrap;
    }
    .resource-song-row > span {
      min-inline-size: 0;
    }
    .task-song-heading {
      grid-template-columns: minmax(0, 1fr) auto;
      padding-inline-end: 14px;
    }
    .task-song-heading > .resource-count {
      display: none;
    }
    .resource-song-row {
      padding-inline-start: 14px;
    }
  }
}
</style>
