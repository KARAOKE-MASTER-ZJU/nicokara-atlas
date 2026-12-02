<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from "vue";
import {
  reviewDuration,
  reviewReason,
} from "../../domain/imports/resource-reviews.ts";
import type {
  makeReviewMatcher,
  ResourceReview,
  ReviewChoice,
} from "../../domain/imports/resource-reviews.ts";
import { useCatalogStore } from "../catalog/catalog-store.ts";

const props = defineProps<{
  review: ResourceReview;
  matcher: ReturnType<typeof makeReviewMatcher>;
  busy: boolean;
}>();
const emit = defineEmits<{ resolve: [choice: ReviewChoice] }>();
const catalog = useCatalogStore();
const inputId = useId();
const query = ref(""),
  chosen = reactive(new Set<string>()),
  versions = reactive(new Map<string, string>());
const defaults = computed(() => props.matcher(props.review));
const options = computed(() =>
  query.value.trim()
    ? props.matcher(props.review, query.value)
    : defaults.value,
);
const choices = computed(() =>
  options.value.map((item) => ({
    ...item,
    versions: catalog.index.versionsBySong.get(item.track.id) ?? [],
  })),
);
const url = computed(() =>
  /^BV[\da-z]{10}$/iu.test(props.review.item.bvid)
    ? "https://www.bilibili.com/video/" +
      props.review.item.bvid +
      "/?p=" +
      props.review.part.page
    : "",
);
watch(query, () => {
  chosen.clear();
  versions.clear();
});

function versionValue(choice: (typeof choices.value)[number]) {
  const picked = versions.get(choice.track.id);
  return choice.versions.some((version) => version.id === picked)
    ? (picked ?? "")
    : choice.versions.length === 1
      ? (choice.versions[0]?.id ?? "")
      : "";
}

function match(items: typeof choices.value) {
  if (props.busy || !items.length) return;
  emit("resolve", {
    action: "match",
    targets: items.map((choice) => ({
      trackId: choice.track.id,
      versionId: versionValue(choice) || undefined,
    })),
  });
}
</script>

<template>
  <article
    class="source-review-item"
    :data-import-review="review.id"
    :aria-busy="busy"
  >
    <div class="review-summary">
      <strong
        >{{ review.item.title }} / P{{ review.part.page
        }}{{ review.part.part ? " · " + review.part.part : "" }}</strong
      >
      <small
        >{{ reviewReason(review.reason) }} ·
        {{ review.item.author || "未知 UP 主" }} ·
        {{ reviewDuration(review.part.duration) }}</small
      >
      <small v-if="defaults.length"
        >可能是：{{
          defaults.map((item) => item.track.title).join(" / ")
        }}</small
      >
      <a v-if="url" :href="url" target="_blank" rel="noopener noreferrer"
        >查看资源</a
      >
    </div>
    <div class="review-controls">
      <label :for="inputId" class="review-query"
        >选择歌曲
        <input
          :id="inputId"
          v-model="query"
          :name="inputId"
          :disabled="busy"
          placeholder="输入歌名搜索"
          autocomplete="off"
        />
      </label>
      <div class="collection-song-candidates">
        <div
          v-for="choice in choices"
          :key="choice.track.id"
          class="source-review-choice"
        >
          <strong
            ><label class="review-select-label">
              <input
                type="checkbox"
                :disabled="busy"
                :checked="chosen.has(choice.track.id)"
                @change="
                  ($event.target as HTMLInputElement).checked
                    ? chosen.add(choice.track.id)
                    : chosen.delete(choice.track.id)
                "
              />
              {{ choice.track.title }}
            </label></strong
          >
          <small>{{ choice.kind }}</small>
          <select
            aria-label="选择原唱"
            :disabled="busy"
            :value="versionValue(choice)"
            @change="
              versions.set(
                choice.track.id,
                ($event.target as HTMLSelectElement).value,
              )
            "
          >
            <option v-if="choice.versions.length !== 1" value="">
              待确认演唱者
            </option>
            <option
              v-for="version in choice.versions"
              :key="version.id"
              :value="version.id"
            >
              {{ version.displayName }}
            </option>
          </select>
          <button type="button" :disabled="busy" @click="match([choice])">
            加入这首歌
          </button>
        </div>
        <button
          v-if="choices.length"
          type="button"
          :disabled="busy || !choices.some((item) => chosen.has(item.track.id))"
          @click="match(choices.filter((item) => chosen.has(item.track.id)))"
        >
          加入所选歌曲
        </button>
        <small v-else>没有候选，可换一个关键词搜索，或暂存未归类。</small>
      </div>
      <div class="review-actions">
        <button
          type="button"
          :disabled="busy"
          @click="emit('resolve', { action: 'unclassified' })"
        >
          暂存未归类
        </button>
        <button
          type="button"
          :disabled="busy"
          @click="emit('resolve', { action: 'ignore' })"
        >
          忽略
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
@layer components {
  .source-review-item {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    align-items: start;
    gap: 16px;
    padding-block: 14px;
    border-block-end: 1px solid var(--line);
  }
  .source-review-item:first-child {
    padding-block-start: 0;
  }
  .source-review-item:last-child {
    border-block-end: 0;
  }
  :is(.review-summary, .review-controls) {
    display: grid;
    min-inline-size: 0;
    gap: 6px;
    overflow-wrap: anywhere;
  }
  .review-summary strong {
    font-size: var(--text-title);
    font-weight: 600;
  }
  .review-summary > a {
    justify-self: start;
  }
  .review-query {
    display: grid;
    min-inline-size: 0;
    gap: 6px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .review-query input {
    font-weight: 400;
    min-inline-size: 0;
  }
  .review-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  small {
    display: block;
    color: var(--muted);
  }
  .collection-song-candidates {
    display: grid;
    gap: 5px;
  }
  .source-review-choice {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 5px 8px;
    padding: 5px;
    background: var(--subtle);
  }
  .source-review-choice select {
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .review-select-label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .review-select-label input {
    flex: none;
  }
  .collection-song-candidates > button {
    justify-self: start;
  }
  @media (max-width: 960px) {
    .source-review-item {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
    }
    .source-review-choice {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .source-review-choice select {
      grid-column: 1;
    }
  }
}
</style>
