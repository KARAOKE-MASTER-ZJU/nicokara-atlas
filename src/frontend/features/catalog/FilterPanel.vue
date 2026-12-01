<script setup lang="ts">
import {computed, nextTick, ref, useTemplateRef, watch} from 'vue'
import SearchField from '../../components/ui/SearchField.vue'
import {dimensionFor, filterDimensions} from '../../domain/catalog/facets.ts'
import type {FilterDimension, FilterOptionGroup} from '../../domain/catalog/facets.ts'
import type {SidebarScope} from '../../domain/catalog/model.ts'
import {groupsIn, moveTag} from '../../domain/library/edit-tags.ts'
import {useNotice} from '../../composables/notice.ts'
import {errorMessage} from '../../services/api/http.ts'
import TagCreator from '../editing/TagCreator.vue'
import {useEditingStore} from '../editing/editing-store.ts'
import {useEditingUi} from '../editing/editing-ui.ts'

const props = defineProps<{
  dimension: FilterDimension
  counts: ReadonlyMap<FilterDimension, number>
  groups: readonly FilterOptionGroup[]
  selected: ReadonlySet<string>
  inDrawer: boolean
  editing: boolean
}>()
const emit = defineEmits<{
  dimension: [id: FilterDimension]; toggle: [id: string, checked: boolean]; clear: []
}>()
const tagQuery = defineModel<string>({required: true})
const options = useTemplateRef('options')
const tabs = useTemplateRef('tabs')
const optionCount = computed(() => props.groups.reduce((total, group) => total + group.labels.length, 0))
const edit = useEditingStore(), ui = useEditingUi(), notify = useNotice()
const target = ref('')
watch(ui.draggedTag, id => { if (!id) target.value = '' })

function changeDimension(dimension: FilterDimension) {
  emit('dimension', dimension)
  if (options.value) options.value.scrollTop = 0
}
function onTabKey(event: KeyboardEvent) {
  const current = filterDimensions.findIndex(item => item.id === props.dimension)
  const last = filterDimensions.length - 1
  const next = event.key === 'ArrowLeft' ? (current + last) % filterDimensions.length
    : event.key === 'ArrowRight' ? (current + 1) % filterDimensions.length
    : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1
  const nextTab = filterDimensions[next]
  if (!nextTab) return
  event.preventDefault()
  changeDimension(nextTab.id)
  void nextTick(() => tabs.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({preventScroll: true}))
}
function choose(event: Event, id: string) {
  if (event.currentTarget instanceof HTMLInputElement) emit('toggle', id, event.currentTarget.checked)
}
function tagCreated(id: string) {
  changeDimension('attributes')
  tagQuery.value = ''
  void nextTick(() => options.value?.querySelector<HTMLButtonElement>('[data-edit-tag="' + CSS.escape(id) + '"]')?.focus())
}
function startDrag(event: DragEvent, id: string) {
  if (!props.editing || !event.dataTransfer) return
  ui.draggedTag.value = id
  event.dataTransfer.setData('text/plain', id)
  event.dataTransfer.effectAllowed = 'copyMove'
}
function over(event: DragEvent, key: string) {
  if (!ui.draggedTag.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  target.value = key
}
function leave(event: DragEvent, key: string) {
  if (target.value !== key || (event.currentTarget instanceof Element && event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget))) return
  target.value = ''
}
function drop(event: DragEvent, scope: SidebarScope, group?: string) {
  const id = ui.draggedTag.value
  if (!id) return
  event.preventDefault()
  ui.draggedTag.value = ''
  if (!group) return
  const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-sidebar-tag]') : null
  try {
    edit.change(next => moveTag(next.data, id, scope, group, row?.dataset.sidebarTag))
    const dimension = dimensionFor(scope, group)
    if (dimension !== props.dimension) { changeDimension(dimension); tagQuery.value = '' }
  } catch (error) { notify(errorMessage(error)) }
}
function dropOnTab(event: DragEvent, dimension: FilterDimension) {
  const scope = dimension === 'attributes' ? 'shared' : dimension === 'uploaders' ? 'resource' : 'song'
  const data = edit.draft?.data
  drop(event, scope, data ? groupsIn(data, scope).find(group => dimensionFor(scope, group) === dimension) : undefined)
}
</script>

<template>
  <aside id="filter-panel" class="filter-panel" :class="{'in-drawer': inDrawer}" aria-label="曲库筛选">
    <div ref="tabs" class="filter-tabs" role="tablist" aria-label="筛选维度" @keydown="onTabKey">
      <button
        v-for="tab in filterDimensions" :id="'catalog-filter-' + tab.id" :key="tab.id" type="button" role="tab"
        aria-controls="catalog-filter-options" :aria-selected="dimension === tab.id"
        :tabindex="dimension === tab.id ? 0 : -1" :class="{'tag-group-drop': target === tab.id}" @click="changeDimension(tab.id)"
        @dragover="over($event, tab.id)" @dragleave="leave($event, tab.id)" @drop="dropOnTab($event, tab.id)"
      >{{ tab.title }}{{ counts.has(tab.id) ? ' · ' + counts.get(tab.id) : '' }}</button>
    </div>
    <div id="catalog-filter-options" class="filter-body" role="tabpanel" :aria-labelledby="'catalog-filter-' + dimension">
      <div class="filter-search-row">
        <SearchField v-model="tagQuery" label="搜索标签" input-id="tagQuery" variant="filter" />
        <TagCreator v-if="editing" @created="tagCreated" />
        <div class="filter-legend"><span>{{ optionCount }} 项</span><span>曲目 / 资源</span></div>
      </div>
      <div ref="options" class="filter-options" :class="{editing}">
        <section v-for="group in groups" :key="group.key" class="filter-group" :class="{'tag-group-drop': target === group.key}"
          :data-sidebar-group="group.name" @dragover="over($event, group.key)" @dragleave="leave($event, group.key)"
          @drop="drop($event, group.scope, group.name)">
          <h3>{{ group.name }}<button v-if="editing" type="button" class="icon-button" :data-delete-tag-group="group.name"
            :data-delete-group-scope="group.scope" :aria-label="'删除分组：' + group.name"
            @click="ui.show({kind: 'group', scope: group.scope, name: group.name})">×</button></h3>
          <div v-for="label in group.labels" :key="label.id" class="filter-row" :data-sidebar-tag="label.id">
            <label class="filter-option" :title="label.name" :draggable="editing || undefined" :data-drag-tag="editing ? label.id : undefined"
              @dragstart="startDrag($event, label.id)" @dragend="ui.draggedTag.value = ''">
              <input type="checkbox" :data-tag="label.id" :checked="selected.has(label.id)" @change="choose($event, label.id)" />
              <span class="filter-name">{{ label.name }}</span>
              <small aria-hidden="true">{{ label.songs }} / {{ label.resources }}</small>
            </label>
            <button v-if="editing" type="button" class="icon-button" :data-edit-tag="label.id"
              :aria-label="'编辑标签：' + label.name" @click="ui.show({kind: 'tag', id: label.id})">✎</button>
          </div>
          <p v-if="!group.labels.length" class="filter-empty">拖动标签到这里</p>
        </section>
        <p v-if="!groups.length" class="empty-state">没有匹配的标签</p>
      </div>
    </div>
    <footer v-if="!inDrawer" class="filter-footer">
      <span>已选 {{ selected.size }} 项</span>
      <button type="button" class="text-button" data-clear-filters :disabled="!selected.size" @click="emit('clear')">清空</button>
    </footer>
  </aside>
</template>

<style scoped>
@layer components {
  .filter-panel {
    min-inline-size: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .filter-panel {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    block-size: max(225px, calc(100svh - 96px));
    overflow: clip;
  }
  .filter-tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 4px;
    padding: 12px 12px 10px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
  }
  .filter-tabs > button {
    min-block-size: 32px;
    padding: 6px 2px;
    border-color: transparent;
    background: transparent;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .filter-tabs > button:hover { background: var(--hover); color: var(--ink); }
  .filter-tabs > button[aria-selected="true"] {
    border-color: transparent;
    background: var(--surface);
    color: var(--accent);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / .08);
  }
  .filter-body { display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .filter-search-row { display: grid; gap: 8px; padding: 12px 12px 10px; border-block-end: 1px solid var(--line); }
  .filter-legend { margin-inline: 2px; }
  .filter-legend, .filter-footer { display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: var(--text-small); }
  .filter-footer { padding: 10px 14px; border-block-start: 1px solid var(--line); background: var(--subtle); }
  .filter-footer button { min-block-size: 27px; }
  .filter-options {
    min-inline-size: 0;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--filter-scroll-thumb) transparent;
    padding: 8px;
  }
  .filter-group + .filter-group { margin-block-start: 5px; }
  .filter-group h3 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-block-size: 23px;
    padding-inline: 7px;
    font-size: var(--text-small);
    color: var(--muted);
  }
  .filter-group:only-child h3 { display: none; }
  .editing .filter-group:only-child h3 { display: flex; }
  .filter-empty { padding: 16px; color: var(--muted); }
  .filter-row { display: flex; align-items: center; gap: 2px; }
  .filter-row + .filter-row { margin-block-start: 2px; }
  .filter-option {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-inline-size: 0;
    padding: 8px 10px;
    border-radius: var(--control-radius);
    font-size: var(--text-small);
    cursor: pointer;
  }
  .filter-option:hover { background: var(--hover); }
  .filter-option[draggable="true"] { cursor: grab; }
  .tag-group-drop { outline: 2px dashed var(--accent); outline-offset: -2px; background: var(--accent-soft); }
  .filter-option input[type="checkbox"] {
    appearance: none;
    inline-size: 15px;
    block-size: 15px;
    border: 1.5px solid var(--field-line);
    border-radius: 4px;
    background: var(--surface);
    cursor: inherit;
  }
  .filter-option input[type="checkbox"]:checked {
    border-color: var(--accent);
    background: var(--accent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3.5 8 3 3 6-6'/%3E%3C/svg%3E") center / 11px no-repeat;
  }
  .filter-option:has(:checked) { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .filter-option:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
  .filter-option small { min-inline-size: 4ch; text-align: end; color: var(--muted); white-space: nowrap; }
  .filter-option:has(:checked) small { color: inherit; }
  .filter-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .filter-panel.in-drawer { block-size: 100%; border: 0; border-radius: 0; grid-template-rows: auto minmax(0, 1fr); }
  .in-drawer .filter-option { min-block-size: 40px; }

  @media (max-width: 395px) {
    .filter-tabs { gap: 3px; padding-inline: 10px; }
  }
  @media (max-width: 360px) {
    .filter-tabs { gap: 2px; padding-inline: 8px; }
    .filter-tabs > button { padding-inline: 0; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .filter-option { transition: background-color 150ms var(--ease-out), color 150ms var(--ease-out); }
  }
  @media (forced-colors: active) {
    .filter-option input[type="checkbox"] { appearance: auto; border: revert; background: revert; }
    .filter-option input[type="checkbox"]:checked { border-color: revert; background: revert; }
    .filter-tabs > button[aria-selected="true"] { border-color: Highlight; }
  }
}
</style>
