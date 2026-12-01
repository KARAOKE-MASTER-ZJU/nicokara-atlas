<script setup lang="ts">
import {nextTick, ref, useTemplateRef} from 'vue'
import {useCatalogStore} from '../features/catalog/catalog-store.ts'
import ResourceWorkspace from '../features/tasks/ResourceWorkspace.vue'

defineProps<{active: boolean}>()
const catalog = useCatalogStore()
const sections = [
  {id: 'resources', label: '资源操作'}, {id: 'add', label: '添加歌曲'},
  {id: 'import', label: '链接导入与待核对'}, {id: 'schedules', label: '定时任务与订阅'},
] as const
type Section = typeof sections[number]['id']
const current = ref<Section>('resources')
const tabs = useTemplateRef('tabs')

function select(section: Section, focus = false) {
  current.value = section
  void nextTick(() => {
    const list = tabs.value, button = list?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (!list || !button) return
    if (focus) button.focus({preventScroll: true})
    const row = list.getBoundingClientRect(), tab = button.getBoundingClientRect()
    if (tab.left < row.left) list.scrollLeft += tab.left - row.left
    else if (tab.right > row.right) list.scrollLeft += tab.right - row.right
  })
}
function onKey(event: KeyboardEvent) {
  const index = sections.findIndex(item => item.id === current.value), total = sections.length
  const next = event.key === 'ArrowLeft' ? (index + total - 1) % total : event.key === 'ArrowRight' ? (index + 1) % total
    : event.key === 'Home' ? 0 : event.key === 'End' ? total - 1 : -1
  const section = sections[next]
  if (!section) return
  event.preventDefault()
  select(section.id, true)
}
</script>

<template>
  <main class="resource-search-page atlas-frame" aria-label="任务">
    <header class="resource-page-heading">
      <h1>任务中心</h1>
      <span class="entry-library-total">曲库共 {{ catalog.snapshot.tracks.length.toLocaleString('zh-CN') }} 首 · {{ catalog.snapshot.videos.length.toLocaleString('zh-CN') }} 个资源</span>
    </header>
    <div ref="tabs" class="task-page-nav" role="tablist" aria-label="任务分区" @keydown="onKey">
      <button v-for="section in sections" :id="'task-tab-' + section.id" :key="section.id" :data-task-tab="section.id" type="button" role="tab"
        :aria-selected="current === section.id" :tabindex="current === section.id ? 0 : -1" @click="select(section.id, true)">{{ section.label }}</button>
    </div>
    <section id="task-resources" class="task-tab-panel" role="tabpanel" aria-labelledby="task-tab-resources" :hidden="current !== 'resources'">
      <ResourceWorkspace :active="active && current === 'resources'" />
    </section>
    <section v-for="section in sections.slice(1)" :key="section.id" class="task-tab-panel" role="tabpanel"
      :aria-labelledby="'task-tab-' + section.id" :hidden="current !== section.id" :tabindex="current === section.id ? 0 : undefined">
      <div class="task-preview-panel">
        <h2>{{ section.label }}</h2>
        <p>此分区暂未接入 Vue 预览，仍可在旧版使用。</p>
      </div>
    </section>
  </main>
</template>

<style scoped>
@layer components {
  .resource-search-page { padding-block: 20px 56px; }
  .resource-page-heading { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: 12px; margin-block-end: 16px; }
  .resource-page-heading h1 { font-size: 1.375rem; line-height: 1.25; font-weight: 700; letter-spacing: -.02em; }
  .entry-library-total { padding: 6px 12px; border: 1px solid var(--line); border-radius: var(--control-radius); background: var(--surface);
    color: var(--secondary); font-size: var(--text-small); font-weight: 500; }
  .task-page-nav {
    display: flex; align-items: stretch; overflow-x: auto; gap: 4px; border-block-end: 1px solid var(--line); scrollbar-width: none;
  }
  .task-page-nav button {
    position: relative; flex: none; border: none; background: transparent; border-radius: 0; padding: 10px 16px;
    white-space: nowrap; font-size: var(--text-body);
  }
  .task-page-nav button:focus-visible { outline-offset: -3px; }
  .task-page-nav button[aria-selected="true"] { color: var(--accent); font-weight: 600; }
  .task-page-nav button[aria-selected="true"]::after { content: ""; position: absolute; inset: auto 12px 0; border-block-end: 2px solid currentColor; }
  .task-tab-panel { margin-block-start: 20px; min-inline-size: 0; }
  .task-preview-panel { padding: 18px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
  .task-preview-panel p { color: var(--muted); margin-block-start: 6px; }
  @media (max-width: 960px) { .resource-search-page { padding-block: 12px 44px; } }
}
</style>
