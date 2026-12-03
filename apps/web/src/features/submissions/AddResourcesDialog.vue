<script setup lang="ts">
import { computed, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  SUBMISSION_BATCH,
  expandLink,
  searchBilibili,
  submitLinks,
} from "@/services/api/submissions-client.ts";
import type {
  PartResult,
  SearchHit,
} from "@/services/api/submissions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useSubmissionStore } from "./submission-store.ts";

const submissions = useSubmissionStore(),
  catalog = useCatalogStore(),
  notify = useNotice();
const song = submissions.adding?.song;
const open = ref(true),
  text = ref(""),
  reviewed = ref(true),
  busy = ref(false),
  cancelled = ref(false),
  progress = ref(""),
  error = ref("");
const results = ref<PartResult[] | null>(null);

// 为指定歌曲找资源：先在 B 站搜索，勾选后提交
const keyword = ref(song ? [song.title, song.artist].join(" ").trim() : "");
const hits = ref<SearchHit[] | null>(null),
  chosen = ref<string[]>([]),
  searching = ref(false);
const collected = computed(
  () => new Set(catalog.snapshot.videos.map((video) => video.bvid)),
);

async function search() {
  if (!keyword.value.trim()) return;
  searching.value = true;
  error.value = "";
  try {
    hits.value = await searchBilibili(keyword.value.trim());
    chosen.value = [];
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    searching.value = false;
  }
}

const isVideo = (line: string) =>
  /^(BV[0-9A-Za-z]{10}|av\d+)$/i.test(line) ||
  /bilibili\.com\/video\//i.test(line);

/** 把输入展开成视频链接：合集、收藏夹、UP 主链接按页读取 */
async function expand(lines: readonly string[]) {
  const videos: string[] = [];
  for (const line of lines) {
    if (isVideo(line)) {
      videos.push(line);
      continue;
    }
    let page = 1,
      after: string | undefined;
    for (;;) {
      if (cancelled.value) return videos;
      progress.value = "正在读取列表第 " + page + " 页：" + line;
      const result = await expandLink(line, page, after);
      videos.push(...result.items.map((item) => item.link));
      if (result.finished || page >= 200) break;
      page = result.page + 1;
      after = result.after;
    }
  }
  return [...new Set(videos)];
}

async function submit() {
  const lines = [
    ...chosen.value,
    ...text.value
      .split(/\s+/)
      .map((line) => line.trim())
      .filter(Boolean),
  ];
  if (!lines.length) {
    error.value = "请粘贴链接，或在搜索结果里勾选视频";
    return;
  }
  busy.value = true;
  cancelled.value = false;
  error.value = "";
  const collectedResults: PartResult[] = [];
  results.value = collectedResults;
  try {
    const videos = await expand(lines);
    for (
      let i = 0;
      i < videos.length && !cancelled.value;
      i += SUBMISSION_BATCH
    ) {
      progress.value =
        "正在收录 " +
        Math.min(i + SUBMISSION_BATCH, videos.length) +
        " / " +
        videos.length +
        " 个视频";
      collectedResults.push(
        ...(await submitLinks(videos.slice(i, i + SUBMISSION_BATCH), {
          songId: song?.id,
          review: reviewed.value ? "reviewed" : "unreviewed",
        })),
      );
      results.value = [...collectedResults];
    }
    progress.value = cancelled.value ? "已停止" : "完成";
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
    if (collectedResults.some((item) => item.status === "created")) {
      await catalog.reload();
      notify("已收录 " + summary.value.created + " 个资源");
    }
  }
}

const summary = computed(() => {
  const list = results.value ?? [];
  const created = list.flatMap((item) =>
    item.status === "created" ? [item] : [],
  );
  return {
    created: created.length,
    attached: created.filter((item) => item.songId).length,
    exists: list.filter((item) => item.status === "exists").length,
    failed: list.filter((item) => item.status === "failed"),
  };
});
const songTitle = (id: string | null) =>
  id ? (catalog.index.songs.get(id)?.title ?? "") : "";

function dismiss() {
  if (busy.value) cancelled.value = true;
  submissions.close();
}
</script>

<template>
  <AppDialog
    v-model="open"
    :title="song ? '为「' + song.title + '」找资源' : '添加资源'"
    form-action="#add-resources"
    wide
    :dirty="Boolean(text || chosen.length) && !results"
    :protect="busy"
    data-add-resources-dialog
    @dismiss="dismiss"
    @submit="submit"
  >
    <template v-if="song">
      <div class="search-row">
        <input
          v-model="keyword"
          type="search"
          name="keyword"
          aria-label="搜索关键词"
          @keydown.enter.prevent="search"
        />
        <button type="button" :disabled="searching" @click="search">
          {{ searching ? "搜索中…" : "在 B 站搜索" }}
        </button>
      </div>
      <ul v-if="hits" class="hit-list" data-search-hits>
        <li v-if="!hits.length" class="dialog-hint">没有搜到结果</li>
        <li v-for="hit in hits" :key="hit.bvid">
          <label>
            <input
              v-model="chosen"
              type="checkbox"
              :value="hit.bvid"
              :disabled="collected.has(hit.bvid)"
            />
            <span>{{ hit.title }}</span>
            <small>
              {{ hit.author }}{{ collected.has(hit.bvid) ? " · 已收录" : "" }}
            </small>
          </label>
        </li>
      </ul>
      <p class="dialog-hint">
        单 P 视频会直接挂到这首歌；多 P 视频按各分 P 标题匹配。
      </p>
    </template>
    <label class="dialog-field"
      >{{ song ? "或粘贴链接" : "视频、合集、收藏夹或 UP 主链接，每行一个"
      }}<textarea
        v-model="text"
        name="links"
        :rows="song ? 2 : 6"
        placeholder="https://www.bilibili.com/video/BV…&#10;BV1xx411c7mD"
      ></textarea>
    </label>
    <label class="check-option"
      ><input
        v-model="reviewed"
        type="checkbox"
        name="reviewed"
      />直接标为已审核</label
    >
    <p v-if="!song" class="dialog-hint">
      曲名和演唱者都对上、且只对上一首歌时会自动挂上；其余的先不挂，可以按标题搜到，审核时再处理。
    </p>
    <StatusMessage :text="progress" tone="muted" />
    <div v-if="results" class="result-summary" data-submission-summary>
      新收录 {{ summary.created }} 个（自动挂歌
      {{ summary.attached }} 个），已收录过 {{ summary.exists }} 个，失败
      {{ summary.failed.length }} 个
      <ul v-if="results.length" class="result-list">
        <li v-for="(item, i) in results" :key="i" :data-status="item.status">
          <template v-if="item.status === 'failed'"
            >✕ {{ item.link }}：{{ item.message }}</template
          >
          <template v-else
            >{{ item.status === "created" ? "＋" : "＝" }} {{ item.title }}
            <small>{{
              item.songId ? "→ " + songTitle(item.songId) : "未挂歌"
            }}</small></template
          >
        </li>
      </ul>
    </div>
    <StatusMessage :text="error" tone="error" />
    <template #actions>
      <button type="button" @click="dismiss">
        {{ busy ? "停止" : results ? "关闭" : "取消" }}
      </button>
      <button type="submit" :disabled="busy">收录</button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .search-row {
    display: flex;
    gap: 8px;
  }
  .search-row input {
    flex: 1;
    min-inline-size: 0;
  }
  .hit-list,
  .result-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 4px;
    max-block-size: 16rem;
    overflow: auto;
    font-size: var(--text-small);
  }
  .hit-list label {
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: 8px;
    align-items: baseline;
  }
  .hit-list small {
    grid-column: 2;
    color: var(--muted);
  }
  .check-option {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: var(--text-small);
  }
  .result-summary {
    display: grid;
    gap: 6px;
    font-size: var(--text-small);
  }
  .result-list small {
    color: var(--muted);
  }
}
</style>
