<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from "vue";
import AtlasIcon from "./AtlasIcon.vue";
import SearchField from "./SearchField.vue";
import { filterDimensions, uploaderOfFacet } from "@/domain/catalog/facets.ts";
import type {
  FilterDimension,
  FilterOption,
  FilterOptionGroup,
} from "@/domain/catalog/facets.ts";
import type { DropPlace, FilterPanelEditor } from "./filter-panel-editor.ts";
import { computeDropPlace } from "./category-touch-drag.ts";
import { useCategoryTouchDrag } from "./use-category-touch-drag.ts";

const props = defineProps<{
  dimension: FilterDimension;
  counts: ReadonlyMap<FilterDimension, number>;
  groups: readonly FilterOptionGroup[];
  selected: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
  inDrawer: boolean;
  editor?: FilterPanelEditor;
  /** 已订阅的 UP 主筛选项；给出时 UP 主列表显示订阅标记和主页入口 */
  subscribedUploaders?: ReadonlySet<string>;
}>();
const emit = defineEmits<{
  dimension: [id: FilterDimension];
  toggle: [id: string, checked: boolean];
  exclude: [id: string, excluded: boolean];
  clear: [];
}>();
const filterQuery = defineModel<string>({ required: true });
const options = useTemplateRef("options");
const tabs = useTemplateRef("tabs");
const optionCount = computed(() =>
  props.groups.reduce((total, group) => total + group.labels.length, 0),
);
const footerSummary = computed(() => {
  const included = props.selected.size;
  const removed = props.excluded.size;
  if (included && removed) return `已选 ${included} · 排除 ${removed}`;
  if (removed) return `已排除 ${removed} 项`;
  return `已选 ${included} 项`;
});
const editing = computed(() => !!props.editor);
const isSubscribedUploader = (id: string) =>
  props.subscribedUploaders?.has(id) ?? false;

// 分类树的折叠状态只在面板里，默认全部展开；搜索时总是展开，免得搜到的项被藏起来
const collapsed = ref(new Set<string>());
const searching = computed(() => !!filterQuery.value.trim());
function toggleBranch(id: string) {
  const next = new Set(collapsed.value);
  if (!next.delete(id)) next.add(id);
  collapsed.value = next;
}
const isOpen = (label: FilterOption) =>
  searching.value || !collapsed.value.has(label.id);
/** 列出的选项去掉折叠起来的上级下面的那些（选项按先序排列） */
function shown(labels: readonly FilterOption[]) {
  if (searching.value) return labels;
  let hiddenBelow: number | null = null;
  return labels.filter((label) => {
    if (hiddenBelow !== null && label.depth > hiddenBelow) return false;
    hiddenBelow =
      label.hasChildren && collapsed.value.has(label.id) ? label.depth : null;
    return true;
  });
}

/**
 * 拖到一行上时按指针高度算落点：上 1/4 排在前面，下 1/4 排在后面，中间放进去；
 * 展开着的上级下沿紧挨着它的第一个下级，那里也算放进去
 */
function dropPlace(event: DragEvent, label: FilterOption): DropPlace {
  const row = event.currentTarget as HTMLElement;
  const { top, height } = row.getBoundingClientRect();
  return computeDropPlace(
    event.clientY,
    top,
    height,
    label.hasChildren && isOpen(label),
  );
}
// 正在拖的那一行：原位淡化，看得出拖的是哪个
const draggingId = ref("");
function expandCategory(id: string) {
  if (!collapsed.value.has(id)) return;
  const next = new Set(collapsed.value);
  next.delete(id);
  collapsed.value = next;
}
const touchDrag = useCategoryTouchDrag({
  optionsEl: () => options.value,
  editor: () => props.editor,
  selected: () => props.selected,
  draggingId,
  onExpand: expandCategory,
});
/**
 * 开始拖一行：把整行原样抬起来当拖影（白底、浅边框、圆角，去掉箭头、引导线和编辑按钮），
 * 从哪里抓就从哪里拎起来；不加阴影，系统会自己给拖影补一层
 */
function dragStart(event: DragEvent, label: FilterOption) {
  if (touchDrag.isInteracting() || event.defaultPrevented) {
    event.preventDefault();
    return;
  }
  props.editor?.start(event, label.id);
  draggingId.value = label.id;
  const row = (event.currentTarget as HTMLElement).closest<HTMLElement>(
    ".filter-row",
  );
  if (!event.dataTransfer || !row) return;
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost
    .querySelectorAll(
      ".tree-guide, .branch-toggle, .branch-spacer, .row-exclude, .row-edit, .collapsed-dot, .collapsed-exclude",
    )
    .forEach((element) => element.remove());
  const checkbox = ghost.querySelector("input");
  if (checkbox) checkbox.checked = props.selected.has(label.id);
  ghost.className = "filter-row";
  Object.assign(ghost.style, {
    position: "fixed",
    insetBlockStart: "-1000px",
    insetInlineStart: "0",
    boxSizing: "border-box",
    inlineSize: rect.width + "px",
    blockSize: rect.height + "px",
    paddingInline: "8px",
    border: "1px solid var(--field-line)",
    borderRadius: "var(--control-radius)",
    background: "var(--surface)",
    color: "var(--ink)",
    fontWeight: "400",
  });
  document.body.append(ghost);
  event.dataTransfer.setDragImage(
    ghost,
    event.clientX - rect.left,
    event.clientY - rect.top,
  );
  // 浏览器在这一刻截好图，之后就可以移除
  setTimeout(() => ghost.remove());
}
function dragEnd() {
  if (touchDrag.isInteracting()) return;
  draggingId.value = "";
  props.editor?.finish();
}
function dropOn(event: DragEvent, label: FilterOption) {
  const place = props.editor?.highlighted(label.id);
  props.editor?.drop(event, label.id);
  // 放进收起的上级后展开它，免得刚拖进去的分类看不见
  if (place === "inside") expandCategory(label.id);
}

/** 折叠起来的上级里有没有已选的下级（有就在名字旁点一个小圆点，免得已选项被藏起来找不到） */
function hiddenSelected(labels: readonly FilterOption[]) {
  const marked = new Set<string>();
  if (searching.value) return marked;
  labels.forEach((label, index) => {
    if (!label.hasChildren || !collapsed.value.has(label.id)) return;
    for (const below of labels.slice(index + 1)) {
      if (below.depth <= label.depth) break;
      if (props.selected.has(below.id)) {
        marked.add(label.id);
        break;
      }
    }
  });
  return marked;
}
/** 折叠起来的上级里有没有被排除的下级（有就在名字旁点一条短横，免得排除项被藏起来找不到） */
function hiddenExcluded(labels: readonly FilterOption[]) {
  const marked = new Set<string>();
  if (searching.value) return marked;
  labels.forEach((label, index) => {
    if (!label.hasChildren || !collapsed.value.has(label.id)) return;
    for (const below of labels.slice(index + 1)) {
      if (below.depth <= label.depth) break;
      if (props.excluded.has(below.id)) {
        marked.add(label.id);
        break;
      }
    }
  });
  return marked;
}
/** 这一组里有没有带下级的项：都没有时省掉左侧箭头那一列 */
const branched = (labels: readonly FilterOption[]) =>
  labels.some((label) => label.hasChildren);
/** 搜索时把名字里命中的部分标出来（只标第一处，忽略大小写） */
function nameParts(name: string) {
  const query = filterQuery.value.trim();
  const at = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [{ text: name, hit: false }];
  return [
    { text: name.slice(0, at), hit: false },
    { text: name.slice(at, at + query.length), hit: true },
    { text: name.slice(at + query.length), hit: false },
  ].filter((part) => part.text);
}

function changeDimension(dimension: FilterDimension) {
  emit("dimension", dimension);
  if (options.value) options.value.scrollTop = 0;
}
function onTabKey(event: KeyboardEvent) {
  const current = filterDimensions.findIndex(
    (item) => item.id === props.dimension,
  );
  const last = filterDimensions.length - 1;
  const next =
    event.key === "ArrowLeft"
      ? (current + last) % filterDimensions.length
      : event.key === "ArrowRight"
        ? (current + 1) % filterDimensions.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : -1;
  const nextTab = filterDimensions[next];
  if (!nextTab) return;
  event.preventDefault();
  changeDimension(nextTab.id);
  void nextTick(() =>
    tabs.value
      ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      ?.focus({ preventScroll: true }),
  );
}
function choose(event: Event, id: string) {
  if (!(event.currentTarget instanceof HTMLInputElement)) return;
  if (props.excluded.has(id)) {
    event.currentTarget.checked = false;
    emit("exclude", id, false);
    return;
  }
  emit("toggle", id, event.currentTarget.checked);
}
/** 新建了分类：列出全部分类，把新的那一行滚到看得见的地方（焦点留在输入框，方便接着建） */
function categoryCreated(id: string) {
  filterQuery.value = "";
  void nextTick(() =>
    options.value
      ?.querySelector<HTMLElement>(
        '[data-filter-option="' + CSS.escape(id) + '"]',
      )
      ?.scrollIntoView({ block: "nearest" }),
  );
}
</script>

<template>
  <aside
    id="filter-panel"
    class="filter-panel"
    :class="{ 'in-drawer': inDrawer }"
    aria-label="曲库筛选"
  >
    <div
      ref="tabs"
      class="filter-tabs"
      role="tablist"
      aria-label="筛选维度"
      @keydown="onTabKey"
    >
      <button
        v-for="tab in filterDimensions"
        :id="'filter-panel-' + tab.id"
        :key="tab.id"
        type="button"
        role="tab"
        aria-controls="filter-panel-options"
        :data-filter-dimension="tab.id"
        :aria-selected="dimension === tab.id"
        :tabindex="dimension === tab.id ? 0 : -1"
        @click="changeDimension(tab.id)"
      >
        {{ tab.title
        }}{{ counts.has(tab.id) ? " · " + counts.get(tab.id) : "" }}
      </button>
    </div>
    <div
      id="filter-panel-options"
      class="filter-body"
      role="tabpanel"
      :aria-labelledby="'filter-panel-' + dimension"
    >
      <div class="filter-search-row">
        <SearchField
          v-model="filterQuery"
          label="搜索筛选项"
          input-id="filterQuery"
          variant="filter"
        />
        <slot
          v-if="editor && dimension === 'categories'"
          name="creator"
          :created="categoryCreated"
        />
        <div class="filter-legend">
          <span>{{ optionCount }} 项</span><span>曲目 / 资源</span>
        </div>
      </div>
      <div
        ref="options"
        class="filter-options"
        :class="{ editing, 'drag-active': !!draggingId }"
      >
        <section
          v-for="group in groups"
          :key="group.key"
          class="filter-group"
          :class="{ 'drop-end': editor?.highlighted(group.key) }"
          :data-filter-group="group.key"
          @dragover="editor?.over($event, group.key)"
          @dragleave="editor?.leave($event, group.key)"
          @drop="editor?.drop($event, null)"
        >
          <h3>{{ group.name }}</h3>
          <div
            v-for="label in shown(group.labels)"
            :key="label.id"
            class="filter-row"
            :class="{
              'is-excluded': excluded.has(label.id),
              'filter-drop': editor?.highlighted(label.id) === 'inside',
              'drop-before': editor?.highlighted(label.id) === 'before',
              'drop-after': editor?.highlighted(label.id) === 'after',
              'drag-source': draggingId === label.id,
              'tree-row': group.key === 'category',
            }"
            :style="{ '--depth': label.depth }"
            :data-filter-option="label.id"
            :data-expanded="
              label.hasChildren && isOpen(label) ? 'true' : undefined
            "
            @dragover="editor?.over($event, label.id, dropPlace($event, label))"
            @dragleave="editor?.leave($event, label.id)"
            @drop="dropOn($event, label)"
          >
            <span
              v-for="level in label.depth"
              :key="level"
              class="tree-guide"
              :style="{ '--level': level - 1 }"
              aria-hidden="true"
            ></span>
            <button
              v-if="label.hasChildren"
              type="button"
              class="branch-toggle"
              :aria-expanded="isOpen(label)"
              :aria-label="(isOpen(label) ? '收起：' : '展开：') + label.name"
              :disabled="searching"
              :data-filter-branch="label.id"
              @click="toggleBranch(label.id)"
            >
              <AtlasIcon name="chevron" />
            </button>
            <span
              v-else-if="group.key === 'category' && branched(group.labels)"
              class="branch-spacer"
              aria-hidden="true"
            ></span>
            <label
              class="filter-option"
              :title="
                label.name +
                (isSubscribedUploader(label.id) ? '（已订阅）' : '')
              "
              :draggable="
                (editor?.draggable(label.id) &&
                  !touchDrag.isTouching(label.id)) ||
                undefined
              "
              :data-drag-filter="
                editor?.draggable(label.id) ? label.id : undefined
              "
              @dragstart="dragStart($event, label)"
              @dragend="dragEnd"
              @touchstart.passive="touchDrag.start($event, label)"
            >
              <input
                type="checkbox"
                :aria-label="
                  label.name +
                  '，' +
                  label.songs +
                  ' 首曲目，' +
                  label.resources +
                  ' 个资源' +
                  (isSubscribedUploader(label.id) ? '，已订阅' : '') +
                  (excluded.has(label.id) ? '，已排除' : '')
                "
                :data-filter="label.id"
                :checked="selected.has(label.id)"
                :disabled="
                  !label.songs &&
                  !selected.has(label.id) &&
                  !excluded.has(label.id)
                "
                @change="choose($event, label.id)"
              />
              <span
                v-if="subscribedUploaders && group.key === 'uploader'"
                class="sub-dot-slot"
                :class="{ 'is-sub': isSubscribedUploader(label.id) }"
                aria-hidden="true"
              ></span>
              <span class="filter-name"
                ><template
                  v-for="(part, index) in nameParts(label.name)"
                  :key="index"
                  ><mark v-if="part.hit">{{ part.text }}</mark
                  ><template v-else>{{ part.text }}</template></template
                ></span
              >
              <span
                v-if="hiddenSelected(group.labels).has(label.id)"
                class="collapsed-dot"
                title="收起的下级里有已选项"
              ></span>
              <span
                v-if="hiddenExcluded(group.labels).has(label.id)"
                class="collapsed-exclude"
                title="收起的下级里有排除项"
              ></span>
              <small aria-hidden="true"
                >{{ label.songs }}<span class="count-sep">/</span
                >{{ label.resources }}</small
              >
            </label>
            <button
              type="button"
              class="row-exclude"
              :data-exclude-filter="label.id"
              :aria-label="
                (excluded.has(label.id) ? '取消排除：' : '排除：') + label.name
              "
              :aria-pressed="excluded.has(label.id)"
              :title="excluded.has(label.id) ? '取消排除' : '排除'"
              :disabled="
                !label.songs &&
                !selected.has(label.id) &&
                !excluded.has(label.id)
              "
              @click="emit('exclude', label.id, !excluded.has(label.id))"
            >
              <AtlasIcon name="ban" />
            </button>
            <a
              v-if="subscribedUploaders && group.key === 'uploader'"
              class="row-link"
              :href="'https://space.bilibili.com/' + uploaderOfFacet(label.id)"
              target="_blank"
              rel="noreferrer"
              :title="'打开 ' + label.name + ' 的 B 站主页'"
              :aria-label="'在 B 站打开 ' + label.name + ' 的主页'"
            >
              <AtlasIcon name="external" />
            </a>
            <button
              v-if="editor?.editable(label.id)"
              type="button"
              class="row-edit"
              :data-edit-category="label.id"
              :aria-label="'编辑分类：' + label.name"
              :title="'编辑分类：' + label.name"
              @click="editor?.edit(label.id)"
            >
              <AtlasIcon name="edit" />
            </button>
          </div>
          <p v-if="!group.labels.length" class="filter-empty">
            还没有分类，在上面新建
          </p>
        </section>
        <p v-if="!groups.length" class="empty-state">没有匹配的筛选项</p>
      </div>
    </div>
    <footer v-if="!inDrawer" class="filter-footer">
      <span>{{ footerSummary }}</span>
      <button
        type="button"
        class="text-button"
        data-clear-filters
        :disabled="!selected.size && !excluded.size && !filterQuery"
        @click="emit('clear')"
      >
        清空
      </button>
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
    grid-template-columns: repeat(3, minmax(0, 1fr));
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
  .filter-tabs > button:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .filter-tabs > button[aria-selected="true"] {
    border-color: transparent;
    background: var(--surface);
    color: var(--accent);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.08);
  }
  .filter-body {
    min-block-size: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .filter-search-row {
    display: grid;
    gap: 8px;
    padding: 12px 12px 10px;
    border-block-end: 1px solid var(--line);
  }
  .filter-legend {
    margin-inline: 2px;
  }
  .filter-legend,
  .filter-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .filter-footer {
    padding: 10px 14px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }
  .filter-footer button {
    min-block-size: 27px;
  }
  .filter-options {
    min-inline-size: 0;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--filter-scroll-thumb) transparent;
    padding: 8px;
  }
  .filter-group + .filter-group {
    margin-block-start: 5px;
  }
  .filter-group h3 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-block-size: 23px;
    padding-inline: 7px;
    font-size: var(--text-small);
    color: var(--muted);
  }
  .filter-group:only-child h3 {
    display: none;
  }
  .filter-empty {
    padding: 16px;
    color: var(--muted);
  }
  /* 一行就是一个整体：箭头、复选框、名字、计数、编辑按钮都在同一个热区和高亮里 */
  .filter-row {
    --guide-x: 15px;
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    min-block-size: 34px;
    padding: 4px 8px;
    border-radius: var(--control-radius);
    font-size: var(--text-small);
  }
  .filter-row.tree-row {
    padding-inline-start: calc(6px + var(--depth, 0) * 16px);
  }
  .filter-row + .filter-row {
    margin-block-start: 1px;
  }
  .filter-row:hover:not(:has(input:disabled, input:checked), .is-excluded) {
    background: var(--hover);
  }
  .filter-row:has(input:checked) {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .filter-row.is-excluded {
    background: var(--hover);
    color: var(--muted);
  }
  .filter-row:has(input:disabled) {
    color: color-mix(in srgb, var(--muted) 70%, var(--surface));
  }
  .filter-row:has(.filter-option:focus-visible, input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* 层级引导线：画在每一层上级箭头的中线上 */
  .tree-guide {
    position: absolute;
    inset-block: -1px;
    inset-inline-start: calc(var(--guide-x) + var(--level) * 16px);
    inline-size: 1px;
    background: var(--line);
    pointer-events: none;
  }
  .filter-option {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-inline-size: 0;
    align-self: stretch;
    cursor: pointer;
  }
  .filter-row:has(input:disabled) .filter-option {
    cursor: not-allowed;
  }
  .filter-option input:disabled {
    opacity: 0.45;
  }
  .filter-option[draggable="true"] {
    cursor: grab;
  }
  .branch-toggle,
  .branch-spacer {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 18px;
    block-size: 22px;
    min-block-size: 0;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
  }
  .branch-toggle:hover:not(:disabled) {
    background: color-mix(in srgb, var(--ink) 6%, transparent);
    color: var(--ink);
  }
  .branch-toggle:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .filter-row:has(input:checked) .branch-toggle {
    color: var(--accent);
  }
  .branch-toggle svg {
    inline-size: 14px;
    block-size: 14px;
    transition: transform 160ms var(--ease-out);
  }
  .branch-toggle[aria-expanded="false"] svg {
    transform: rotate(-90deg);
  }
  .collapsed-dot {
    flex: none;
    inline-size: 6px;
    block-size: 6px;
    margin-inline-start: -4px;
    border-radius: 999px;
    background: var(--accent);
  }
  .collapsed-exclude {
    flex: none;
    inline-size: 7px;
    block-size: 2px;
    margin-inline-start: -2px;
    border-radius: 999px;
    background: var(--secondary);
  }
  /* 放进这一行做下级：整行实线框住 */
  .filter-row.filter-drop {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
    color: var(--accent);
    font-weight: 600;
  }
  .filter-drop .branch-toggle,
  .filter-drop .filter-option small,
  .filter-drop .count-sep {
    color: var(--accent);
  }
  .filter-drop :is(.row-edit, .row-exclude) {
    visibility: hidden;
  }
  /* 被拖走的那一行：原位留一个浅灰空槽 */
  .filter-row.drag-source {
    background: var(--subtle);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .drag-source > :not(.tree-guide) {
    opacity: 0.24;
  }
  .drag-source :is(.row-edit, .row-exclude) {
    visibility: hidden;
  }
  /* 拖动时不显示悬停效果：浏览器拖动期间悬停状态停在按下时的那一行，会盖住空槽 */
  .drag-active
    .filter-row:hover:not(
      .filter-drop,
      .drag-source,
      :has(input:checked),
      .is-excluded
    ) {
    background: transparent;
  }
  .drag-active .filter-row.drag-source:hover {
    background: var(--subtle);
  }
  .drag-active .filter-row:hover :is(.row-edit, .row-exclude) {
    background: transparent;
    box-shadow: none;
    color: color-mix(in srgb, var(--muted) 60%, var(--surface));
  }
  /* 编辑时分类列表下面留一块空白：拖到这里 = 顶层最后，落点是列表底部的一条插入线 */
  .editing .filter-group[data-filter-group="category"] {
    --drop-tail: 28px;
    position: relative;
    padding-block-end: var(--drop-tail);
  }
  /* 顶层最后：插入线画在列表底部空白的上沿（样式见下面的插入线） */
  .filter-group.drop-end::after {
    inset-block-end: calc(var(--drop-tail, 0px) - 1.5px);
  }
  .filter-group.drop-end::before {
    inset-block-end: calc(var(--drop-tail, 0px) - 4px);
  }
  /* 编辑时没有歌曲的分类照常显示（只是不能用来筛选），可以拖 */
  .editing .filter-row:has(input:disabled) {
    color: inherit;
  }
  .editing .filter-row:has(input:disabled) .filter-option small {
    color: var(--muted);
  }
  .editing .filter-row .filter-option[data-drag-filter] {
    cursor: grab;
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
  }
  /* 插入线：2px 主题色横线，左端一个空心圆点对齐落下去的那一层的缩进 */
  .drop-before::after,
  .drop-after::after,
  .filter-group.drop-end::after {
    content: "";
    position: absolute;
    z-index: 1;
    inset-inline: calc(6px + var(--depth, 0) * 16px) 6px;
    block-size: 2px;
    border-radius: 1px;
    background: var(--accent);
    pointer-events: none;
  }
  .drop-before::before,
  .drop-after::before,
  .filter-group.drop-end::before {
    content: "";
    position: absolute;
    z-index: 1;
    inset-inline-start: calc(3px + var(--depth, 0) * 16px);
    box-sizing: border-box;
    inline-size: 7px;
    block-size: 7px;
    border: 2px solid var(--accent);
    border-radius: 999px;
    background: var(--surface);
    pointer-events: none;
  }
  .drop-before::after {
    inset-block-start: -1.5px;
  }
  .drop-after::after {
    inset-block-end: -1.5px;
  }
  .drop-before::before {
    inset-block-start: -4px;
  }
  .drop-after::before {
    inset-block-end: -4px;
  }
  .filter-option input[type="checkbox"] {
    appearance: none;
    flex: none;
    inline-size: 15px;
    block-size: 15px;
    margin: 0;
    border: 1.5px solid var(--field-line);
    border-radius: 4px;
    background: var(--surface);
    cursor: inherit;
  }
  .filter-option input[type="checkbox"]:checked {
    border-color: var(--accent);
    background: var(--accent)
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3.5 8 3 3 6-6'/%3E%3C/svg%3E")
      center / 11px no-repeat;
  }
  .filter-row.is-excluded .filter-option input[type="checkbox"] {
    border-color: var(--secondary);
    background: var(--secondary)
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M4 8h8'/%3E%3C/svg%3E")
      center / 11px no-repeat;
  }
  .filter-option input:focus-visible {
    outline: none;
  }
  .filter-option small {
    flex: none;
    margin-inline-start: auto;
    padding-inline-start: 6px;
    font-size: 11.5px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    white-space: nowrap;
  }
  .count-sep {
    margin-inline: 1px;
    color: color-mix(in srgb, var(--muted) 60%, var(--surface));
  }
  .filter-row:has(input:checked) .filter-option small,
  .filter-row:has(input:checked) .count-sep {
    color: var(--accent);
    opacity: 0.85;
  }
  .filter-row.is-excluded .filter-option small {
    color: var(--secondary);
  }
  .filter-row:has(input:disabled) .filter-option small {
    color: inherit;
  }
  .filter-name {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .filter-row.is-excluded .filter-name {
    text-decoration: line-through;
    color: var(--muted);
  }
  .filter-name mark {
    padding-inline: 1px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: inherit;
  }
  .filter-row:has(.sub-dot-slot) .filter-option {
    gap: 7px;
  }
  .sub-dot-slot {
    flex: none;
    inline-size: 6px;
    block-size: 6px;
    border-radius: 999px;
    background: transparent;
  }
  .sub-dot-slot.is-sub {
    background: var(--success);
  }
  .filter-row.is-excluded .sub-dot-slot.is-sub {
    opacity: 0.6;
  }
  /* 排除按钮、编辑按钮与主页入口：平时淡化，悬停这一行或聚焦时浮起 */
  .row-exclude,
  .row-edit,
  .row-link {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 22px;
    block-size: 22px;
    min-block-size: 0;
    margin-inline: 2px -2px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: color-mix(in srgb, var(--muted) 56%, var(--surface));
    text-decoration: none;
  }
  .row-edit,
  .row-link {
    margin-inline-end: -3px;
  }
  .row-exclude svg {
    inline-size: 13.5px;
    block-size: 13.5px;
  }
  .row-edit svg {
    inline-size: 13px;
    block-size: 13px;
  }
  .row-link svg {
    inline-size: 12.5px;
    block-size: 12.5px;
  }
  .row-exclude:disabled {
    opacity: 0.28;
    cursor: not-allowed;
  }
  .filter-row:hover .row-exclude:not(:disabled),
  .row-exclude:focus-visible,
  .filter-row:hover .row-edit,
  .row-edit:focus-visible,
  .filter-row:hover .row-link,
  .row-link:focus-visible {
    background: var(--surface);
    color: var(--secondary);
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.08);
  }
  .row-link:hover {
    color: var(--accent);
  }
  .filter-row.is-excluded .row-exclude {
    color: var(--secondary);
  }
  .filter-row.is-excluded:hover .row-exclude {
    background: var(--surface);
    color: var(--ink);
  }
  .filter-row:has(input:checked) .row-exclude {
    color: color-mix(in srgb, var(--accent) 55%, var(--surface));
  }
  .filter-row:has(input:checked) .row-edit,
  .filter-row:has(input:checked) .row-link {
    color: var(--accent);
    opacity: 0.75;
  }
  .filter-panel.in-drawer {
    block-size: 100%;
    border: 0;
    border-radius: 0;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .in-drawer .filter-row {
    min-block-size: 40px;
  }
  .in-drawer .row-exclude {
    inline-size: 26px;
    block-size: 26px;
  }

  @media (max-width: 960px) {
    /* 窄屏内联面板（编辑模式）：高度给选项列表本身，避免被上方搜索与新建行挤成一行 */
    .filter-panel:not(.in-drawer) {
      block-size: auto;
    }
    .filter-panel:not(.in-drawer) .filter-options {
      max-block-size: clamp(220px, 38svh, 320px);
    }
    .filter-panel:not(.in-drawer) :is(.row-exclude, .row-edit, .row-link) {
      inline-size: 24px;
      block-size: 24px;
    }
    .filter-panel:not(.in-drawer) .row-link {
      color: var(--muted);
    }
  }
  @media (max-width: 395px) {
    .filter-tabs {
      gap: 3px;
      padding-inline: 10px;
    }
  }
  @media (max-width: 360px) {
    .filter-tabs {
      gap: 2px;
      padding-inline: 8px;
    }
    .filter-tabs > button {
      padding-inline: 0;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .filter-row {
      transition:
        background-color 150ms var(--ease-out),
        color 150ms var(--ease-out);
    }
  }
  @media (forced-colors: active) {
    .sub-dot-slot.is-sub {
      background: Highlight;
    }
    .filter-option input[type="checkbox"] {
      appearance: auto;
      border: revert;
      background: revert;
    }
    .filter-option input[type="checkbox"]:checked,
    .filter-row.is-excluded .filter-option input[type="checkbox"] {
      border-color: revert;
      background: revert;
    }
    .filter-tabs > button[aria-selected="true"] {
      border-color: Highlight;
    }
  }
}
</style>
