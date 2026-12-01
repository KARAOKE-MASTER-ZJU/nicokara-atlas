<script setup lang="ts">
import {computed} from 'vue'
import AtlasIcon from '../../components/ui/AtlasIcon.vue'
import {songCredits} from '../../domain/catalog/credits.ts'
import type {Tag} from '../../domain/catalog/model.ts'
import type {CatalogResult} from '../../domain/catalog/search.ts'
import {preferredResource, resourceUnavailable, safeResourceUrl, sortedResources} from '../../domain/catalog/resources.ts'
import {openResource} from '../../services/browser/resource-actions.ts'
import ResourceRow from './ResourceRow.vue'

const props = defineProps<{
  entry: CatalogResult
  tags: ReadonlyMap<string, Tag>
  expanded: boolean
  favorite: boolean
  preferredId?: string
  now: number
}>()
const emit = defineEmits<{toggle: [id: string]; copy: [text: string, complete: boolean]; unavailable: []}>()

const song = computed(() => props.entry.song)
const resources = computed(() => sortedResources(props.entry.versions.flatMap(version => version.resources), props.now))
const usable = computed(() => resources.value.filter(resource => !resourceUnavailable(resource)))
const vocals = computed(() => ['on', 'off'].filter(type => usable.value.some(resource => resource.tagIds.includes(type))))
const preferredUrl = computed(() => safeResourceUrl(preferredResource(usable.value, props.preferredId)?.url ?? ''))
const credits = computed(() => songCredits(song.value, props.entry.versions.map(item => item.version), props.tags))
const badges = computed(() => [...new Set([
  ...[...song.value.tagIds, ...props.entry.versions.flatMap(item => item.version.tagIds)]
    .filter(id => id === 'on' || id === 'off'),
  ...song.value.tagIds.filter(id => id === 'audit-exact-same-title'),
])].flatMap(id => {
  const tag = props.tags.get(id)
  return tag ? [tag] : []
}))
const favoriteLabel = computed(() => props.favorite ? '取消收藏' : '收藏到默认收藏夹')
</script>

<template>
  <article class="track-card" :data-track-id="song.id">
    <header class="track-head">
      <div class="track-info">
        <h2>
          <a v-if="preferredUrl" class="song-play-link" :href="preferredUrl" target="_blank" rel="noopener noreferrer"
            title="播放优先资源" @click="openResource">{{ song.title }}</a>
          <template v-else>{{ song.title }}</template>
        </h2>
        <div class="track-meta">
          <span v-if="credits.short" class="track-performers-inline" :title="credits.full">{{ credits.short }}</span>
        </div>
        <div v-if="badges.length" class="song-selected-tags">
          <span v-for="tag in badges" :key="tag.id" class="mini-tag">{{ tag.name }}</span>
        </div>
      </div>
      <div class="track-actions">
        <div class="track-stats">
          <span v-if="vocals.length" class="row-vocals" :aria-label="vocals.map(type => type === 'on' ? 'On Vocal' : 'Off Vocal').join(' / ')">
            <template v-for="(vocal, index) in vocals" :key="vocal"><span v-if="index"> / </span><span :class="'vocal-' + vocal">{{ vocal === 'on' ? 'On' : 'Off' }}</span></template>
          </span>
          <span class="resource-count">{{ usable.length }} 个资源</span>
        </div>
        <div class="track-buttons">
          <button v-if="preferredUrl" type="button" class="icon-button song-action-icon" aria-label="复制优先资源链接"
            title="复制优先资源链接" @click="emit('copy', preferredUrl, false)"><AtlasIcon name="copy" /></button>
          <button type="button" class="icon-button song-action-icon preview-placeholder" :class="{liked: favorite}"
            :aria-pressed="favorite" :title="favoriteLabel" :aria-label="favoriteLabel" disabled><AtlasIcon name="heart" /></button>
          <button type="button" class="icon-button song-action-icon resource-toggle" :data-toggle-resources="song.id"
            :disabled="!resources.length" :aria-expanded="expanded" :aria-label="expanded ? '收起资源' : '展开资源'"
            @click="emit('toggle', song.id)"><AtlasIcon name="chevron" /></button>
        </div>
      </div>
    </header>
    <div v-if="expanded" class="video-list">
      <ResourceRow v-for="resource in resources" :key="resource.id" :resource="resource" :tags="tags"
        :preferred="preferredId === resource.id" @copy="(text, complete) => emit('copy', text, complete)"
        @unavailable="emit('unavailable')" />
    </div>
  </article>
</template>

<style scoped>
@layer components {
  .track-card + .track-card { border-block-start: 1px solid var(--line); }
  .track-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 14px;
    padding: 12px 20px;
  }
  .track-head:hover, .track-head:has(.resource-toggle[aria-expanded="true"]) { background: var(--subtle); }
  .track-info { min-inline-size: 0; }
  .track-info h2 { font-weight: 600; line-height: 1.5; }
  :is(.track-info h2, .track-performers-inline) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .track-meta { margin-block-start: 2px; }
  .song-play-link { color: inherit; text-decoration: none; }
  .song-play-link:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
  .track-performers-inline { display: block; color: var(--secondary); font-size: var(--text-small); }
  .track-actions, .track-stats, .track-buttons { display: flex; align-items: center; gap: 14px; }
  .track-buttons { gap: 4px; justify-content: end; min-inline-size: calc(3 * 34px + 2 * 4px); }
  .resource-count, .row-vocals { font-size: var(--text-small); white-space: nowrap; }
  .resource-count { min-inline-size: 68px; color: var(--muted); text-align: end; }
  .resource-toggle[aria-expanded="true"] { color: var(--accent); }
  .resource-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
  .song-action-icon.liked { color: var(--accent); }
  .song-action-icon.liked svg { fill: currentColor; }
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
  .song-selected-tags { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-block-start: 6px; }

  @media (max-width: 960px) {
    .track-head { padding: 12px 14px; gap: 10px; }
    .track-stats { display: none; }
    .track-buttons { min-inline-size: 0; }
    .video-list { padding-inline: 24px 14px; }
    .video-list::before { inset-inline-start: 14px; }
  }
}
</style>
