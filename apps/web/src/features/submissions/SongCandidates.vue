<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import { formatArtists } from "@/domain/catalog/credits.ts";
import { searchMoveTargets } from "@/domain/library/move-resource.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import type { SongCandidate } from "@/services/api/submissions-client.ts";

// 一个资源可以挂的歌：程序给的候选，加上用户搜出来选中的。
// 单选；再点一次已选中的就是不挂。选择只改 v-model，不写库

const props = defineProps<{
  candidates: readonly SongCandidate[];
  disabled: boolean;
}>();
const selected = defineModel<string | null>({ required: true });
const catalog = useCatalogStore();
const searching = ref(false),
  query = ref("");
// 用户搜出来选过的歌，收起搜索后和候选列在一起
const extra = ref<SongCandidate[]>([]);
const picker = useTemplateRef("picker");
const searchInput = useTemplateRef("searchInput");
const opener = useTemplateRef("opener");
const choices = computed(() => {
  if (!searching.value) return [...props.candidates, ...extra.value];
  if (!query.value.trim()) return [];
  return searchMoveTargets(catalog.snapshot, null, query.value)
    .slice(0, 50)
    .flatMap(({ id }) => {
      const song = catalog.index.songs.get(id);
      return song ? [song] : [];
    });
});

// 这一行靠近列表底部时，搜索结果会落在可见范围外：结果变化后滚到看得见
watch(
  choices,
  () => {
    if (searching.value) picker.value?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" },
);

async function openSearch() {
  query.value = "";
  searching.value = true;
  await nextTick();
  searchInput.value?.focus();
}

async function closeSearch() {
  searching.value = false;
  await nextTick();
  opener.value?.focus();
}

function choose(song: SongCandidate) {
  if (!searching.value) {
    selected.value = selected.value === song.id ? null : song.id;
    return;
  }
  if (
    ![...props.candidates, ...extra.value].some((item) => item.id === song.id)
  )
    extra.value.push(song);
  selected.value = song.id;
  void closeSearch();
}
</script>

<template>
  <div ref="picker" :class="searching ? 'inline-picker' : 'item-sub'">
    <div v-if="searching" class="inline-search-bar">
      <AtlasIcon class="ic-s" name="search" />
      <input
        ref="searchInput"
        v-model="query"
        aria-label="搜索歌曲"
        placeholder="歌名、别名或演唱者"
        class="inline-search-input"
        autocomplete="off"
        :disabled="disabled"
        @keydown.enter.prevent
        @keydown.esc.stop.prevent="closeSearch"
      />
      <button
        type="button"
        class="inline-close"
        aria-label="收起歌曲搜索"
        :disabled="disabled"
        @click="closeSearch"
      >
        <AtlasIcon name="close" />
      </button>
    </div>
    <div
      v-if="searching ? Boolean(query.trim()) : choices.length > 0"
      :class="searching ? 'inline-results' : 'item-sub'"
    >
      <button
        v-for="choice in choices"
        :key="choice.id"
        type="button"
        class="cand-item"
        :class="{ 'is-selected': selected === choice.id }"
        :aria-pressed="selected === choice.id"
        :disabled="disabled"
        @click="choose(choice)"
      >
        <span class="radio-dot" aria-hidden="true"></span>
        <span class="cand-title" :title="choice.title">{{ choice.title }}</span>
        <span
          v-if="choice.artists.length"
          class="cand-artist"
          :title="formatArtists(choice.artists)"
          >{{ formatArtists(choice.artists) }}</span
        >
      </button>
      <p
        v-if="searching && query.trim() && !choices.length"
        class="inline-empty"
      >
        没有找到匹配的歌曲
      </p>
    </div>
    <button
      v-if="!searching"
      ref="opener"
      type="button"
      class="text-button"
      :disabled="disabled"
      @click="openSearch"
    >
      <AtlasIcon class="ic-trigger" name="search" />{{
        choices.length ? "其他歌曲" : "搜索歌曲"
      }}
    </button>
  </div>
</template>

<style scoped>
@layer components {
  .item-sub {
    padding-left: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    min-width: 0;
  }

  .cand-item {
    justify-content: flex-start;
    display: flex;
    align-items: center;
    gap: 8px;
    width: calc(100% + 16px);
    margin-inline: -8px;
    min-block-size: 30px;
    padding: 4px 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    font-size: 12.5px;
    line-height: 1.35;
    color: var(--ink);
  }
  .cand-item:hover:not(:disabled) {
    background: var(--hover);
  }
  .cand-item.is-selected {
    background: var(--accent-soft);
  }

  .radio-dot {
    flex: none;
    width: 14px;
    height: 14px;
    border-radius: 999px;
    border: 1.5px solid var(--field-line);
    background: var(--surface);
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .cand-item:hover:not(:disabled) .radio-dot {
    border-color: var(--muted);
  }
  .cand-item.is-selected .radio-dot {
    border-color: var(--accent);
    background: var(--surface);
  }
  .cand-item.is-selected .radio-dot::after {
    content: "";
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--accent);
  }

  /* 地方不够时先截演唱者，曲名尽量完整 */
  .cand-title {
    flex: 0 0 auto;
    max-width: 70%;
    font-weight: 500;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cand-item.is-selected .cand-title {
    color: var(--accent);
    font-weight: 600;
  }
  .cand-artist {
    flex: 0 1 auto;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cand-item.is-selected .cand-artist {
    color: var(--secondary);
  }

  .text-button {
    min-block-size: 0;
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 1px;
    padding: 3px 6px;
    margin-left: -6px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.4;
  }
  .text-button:hover:not(:disabled) {
    background: var(--accent-soft);
  }
  .ic-trigger {
    flex: none;
    width: 13px;
    height: 13px;
  }

  .inline-picker {
    width: 100%;
    margin-top: 2px;
    border: 1px solid var(--field-line);
    border-radius: 6px;
    background: var(--surface);
    overflow: hidden;
  }
  .inline-search-bar {
    position: relative;
    display: flex;
    align-items: center;
    background: var(--surface);
  }
  .inline-search-bar .ic-s {
    pointer-events: none;
    position: absolute;
    left: 9px;
    width: 13px;
    height: 13px;
    color: var(--muted);
  }
  .inline-search-input {
    box-sizing: border-box;
    width: 100%;
    height: 32px;
    min-block-size: 0;
    padding: 0 30px 0 28px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: 400 12.5px/1 var(--font);
  }
  .inline-close {
    position: absolute;
    right: 4px;
    width: 24px;
    height: 24px;
    min-block-size: 0;
    padding: 0;
    background: transparent;
    border: 0;
    display: inline-grid;
    place-items: center;
    color: var(--muted);
  }
  .inline-results {
    max-height: 12rem;
    overflow: auto;
    padding: 4px 6px;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    background: var(--surface);
  }
  .inline-results .cand-item {
    width: 100%;
    margin-inline: 0;
  }
  .inline-empty {
    margin: 0;
    padding: 10px 8px;
    background: var(--surface);
    color: var(--muted);
    font-size: 12.5px;
    text-align: center;
  }
}
</style>
