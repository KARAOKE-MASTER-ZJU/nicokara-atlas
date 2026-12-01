<script setup lang="ts">
import {computed} from 'vue'
import AtlasIcon from '../../components/ui/AtlasIcon.vue'
import type {Resource, Tag} from '../../domain/catalog/model.ts'
import {resourceUnavailable, safeResourceUrl, videoShareText} from '../../domain/catalog/resources.ts'
import {openResource} from '../../services/browser/resource-actions.ts'

const props = defineProps<{resource: Resource; tags: ReadonlyMap<string, Tag>; preferred: boolean}>()
const emit = defineEmits<{copy: [text: string, complete: boolean]; unavailable: []}>()
const unavailable = computed(() => resourceUnavailable(props.resource))
const url = computed(() => unavailable.value ? undefined : safeResourceUrl(props.resource.url))
const status = computed(() => props.resource.resourceCheck?.reasonCode === 'owner_only' ? '仅 UP 主自己可见' : '资源不可用')
const failedAt = computed(() => props.resource.resourceCheck?.unavailableAt ?? props.resource.resourceCheck?.checkedAt)
const metadata = computed(() => [
  props.resource.platform?.toLowerCase() === 'bilibili' ? '' : props.resource.platform,
  props.resource.duration,
  props.resource.uploader ? 'UP 主：' + props.resource.uploader : '',
  unavailable.value && failedAt.value ? '失效检测：' + new Date(failedAt.value).toLocaleString('zh-CN') : '',
].filter(Boolean).join(' · '))
const labels = computed(() => [...new Set(props.resource.tagIds)].flatMap(id => {
  const tag = props.tags.get(id)
  return tag ? [tag] : []
}).sort((a, b) => Number(['on', 'off'].includes(a.id)) - Number(['on', 'off'].includes(b.id)) ||
  a.name.localeCompare(b.name, 'en', {sensitivity: 'base'})))
const vocal = computed(() => unavailable.value ? [] :
  labels.value.filter(tag => ['on', 'off', 'vocal-pending-confirmation'].includes(tag.id)))
const audit = computed(() => labels.value.filter(tag => ['audit-pending-delete', 'audit-pending-recheck'].includes(tag.id)))
function copy() {
  if (url.value) emit('copy', videoShareText(props.resource.title, url.value), true)
}
</script>

<template>
  <div class="video-row" :class="{'resource-unavailable': unavailable}" :data-resource-id="resource.id">
    <div class="video-info">
      <a v-if="url" class="resource-link" :href="url" target="_blank" rel="noreferrer" @click="openResource">
        <strong>{{ resource.title }}</strong>
      </a>
      <a v-else class="resource-link" aria-disabled="true" :title="unavailable ? status : undefined" @click="unavailable && emit('unavailable')">
        <strong>{{ resource.title }}</strong>
      </a>
      <div class="video-meta">
        <span v-if="metadata" class="resource-meta-text">{{ metadata }}</span>
        <span class="video-tags">
          <span v-for="tag in audit" :key="tag.id" class="mini-tag">{{ tag.name }}</span>
          <span v-if="unavailable" class="video-resource-status"><span class="mini-tag" :title="failedAt ? '失效检测时间：' + new Date(failedAt).toLocaleString('zh-CN') : undefined">{{ status }}</span></span>
        </span>
      </div>
    </div>
    <div class="video-resource-actions">
      <span v-if="vocal.length" class="video-vocal-tags">
        <template v-for="(tag, index) in vocal" :key="tag.id"><span v-if="index"> / </span><span :class="'vocal-' + tag.id">{{ tag.name }}</span></template>
      </span>
      <button type="button" class="resource-preference preview-placeholder" :aria-pressed="preferred"
        :aria-label="preferred ? '取消偏好资源' : '设为偏好资源'" disabled>
        <AtlasIcon name="star" />
      </button>
      <button v-if="url" type="button" class="video-copy" aria-label="复制视频完整分享文本" title="复制完整分享文本" @click="copy">
        <AtlasIcon name="copy" />
      </button>
    </div>
  </div>
</template>

<style scoped>
@layer components {
  .video-row { display: flex; align-items: center; gap: 14px; padding: 9px 10px; border-radius: var(--control-radius); }
  .video-row:hover { background: var(--surface); }
  .video-info { flex: 1; min-inline-size: 0; }
  .resource-link { color: inherit; text-decoration: none; }
  .resource-link { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .resource-link strong { font-weight: 500; }
  .resource-link[href]:hover { color: var(--accent); text-decoration: underline; }
  .resource-unavailable .resource-link { color: var(--muted); text-decoration: line-through; }
  .video-meta, .video-tags, .video-resource-actions { display: flex; align-items: center; gap: 4px 7px; flex-wrap: wrap; }
  .video-meta { margin-block-start: 2px; gap: 4px 10px; font-size: var(--text-small); }
  .resource-meta-text { color: var(--muted); }
  .video-vocal-tags { padding-inline-end: 2px; white-space: nowrap; font-size: var(--text-small); }
  :is(.video-copy, .resource-preference) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding-inline: 6px;
    border-color: transparent;
    background: transparent;
    min-inline-size: 32px;
  }
  .resource-preference[aria-pressed="true"] { color: var(--accent); }
  .video-resource-status { color: var(--warning); }

  .resource-preference[aria-pressed="true"] svg { fill: currentColor; }
  @media (max-width: 960px) {
    .video-row { gap: 8px; }
    .video-resource-actions { justify-content: end; gap: 3px; }
    .video-vocal-tags { flex-basis: 100%; text-align: end; }
  }
}
</style>
