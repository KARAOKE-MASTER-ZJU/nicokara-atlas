<script setup lang="ts">
import { computed, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  SUBMISSION_BATCH,
  attachVideo,
  expandLink,
  searchBilibili,
  submitLinks,
} from "@/services/api/submissions-client.ts";
import type {
  PartResult,
  SearchHit,
} from "@/services/api/submissions-client.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useSubmissionStore } from "./submission-store.ts";

type Created = Exclude<PartResult, { status: "failed" }>;

const submissions = useSubmissionStore(),
  account = useAccountStore(),
  catalog = useCatalogStore(),
  notify = useNotice();
const song = submissions.adding?.song;
const open = ref(true),
  text = ref(""),
  // 所有人收录的默认都是未审核；只有管理员能勾选直接算已审核
  reviewed = ref(false),
  busy = ref(false),
  cancelled = ref(false),
  progress = ref(""),
  error = ref("");
const results = ref<PartResult[] | null>(null);
// 用户在「同名歌曲」询问里挂上的资源：资源 id → 歌曲 id
const attached = ref(new Map<string, string>());
const attaching = ref("");

// 为指定歌曲找资源：先在 B 站搜索，勾选后提交
const keyword = ref(song ? [song.title, song.artist].join(" ").trim() : "");
const hits = ref<SearchHit[] | null>(null),
  chosen = ref<string[]>([]),
  searching = ref(false),
  searchedFully = ref(false);
const collected = computed(
  () => new Set(catalog.snapshot.videos.map((video) => video.bvid)),
);
const videoLink = (bvid: string, page = 1) =>
  "https://www.bilibili.com/video/" +
  bvid +
  "/" +
  (page > 1 ? "?p=" + page : "");

async function search(quick = true) {
  if (!keyword.value.trim()) return;
  searching.value = true;
  error.value = "";
  try {
    const found = await searchBilibili(keyword.value.trim(), quick);
    // 完整搜索时保留已勾选的，并把新结果补在后面
    hits.value = quick
      ? found
      : [
          ...(hits.value ?? []),
          ...found.filter(
            (hit) => !hits.value?.some((item) => item.bvid === hit.bvid),
          ),
        ];
    if (quick) chosen.value = [];
    searchedFully.value = !quick;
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

const summary = computed(() => {
  const list = results.value ?? [];
  const created = list.flatMap((item) =>
    item.status === "created" ? [item] : [],
  );
  return {
    created: created.length,
    attached: created.filter(
      (item) => item.songId || attached.value.has(item.id),
    ).length,
    exists: list.filter((item) => item.status === "exists").length,
    failed: list.filter((item) => item.status === "failed"),
  };
});
// 没挂上、但曲库里有同名歌曲、且还没处理的资源
const pendingCandidates = computed(() =>
  (results.value ?? []).filter(
    (item): item is Created =>
      item.status === "created" &&
      !item.songId &&
      !attached.value.has(item.id) &&
      !!item.candidates?.length,
  ),
);

function summaryText() {
  const { created, attached: linked, exists } = summary.value;
  return (
    "已收录 " +
    created +
    " 个资源" +
    (linked ? "（已关联歌曲 " + linked + " 个）" : "") +
    (exists ? "，另有 " + exists + " 个此前已收录" : "")
  );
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
          ...(account.isAdmin && reviewed.value
            ? { review: "reviewed" as const }
            : {}),
        })),
      );
      results.value = [...collectedResults];
    }
    progress.value = cancelled.value ? "已停止" : "";
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
  }
  if (collectedResults.some((item) => item.status === "created"))
    await catalog.reload();
  // 全部成功、也没有要确认的同名歌曲时直接关闭，避免用户以为没加上反复点
  if (
    !error.value &&
    !cancelled.value &&
    !summary.value.failed.length &&
    !pendingCandidates.value.length
  ) {
    notify(summaryText());
    close();
  }
}

async function attach(item: Created, songId: string) {
  attaching.value = item.id;
  error.value = "";
  try {
    await attachVideo(item.id, songId);
    attached.value = new Map(attached.value).set(item.id, songId);
    await catalog.reload();
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    attaching.value = "";
  }
}
function skip(item: Created) {
  attached.value = new Map(attached.value).set(item.id, "");
}

const songTitle = (id: string | null | undefined) =>
  id ? (catalog.index.songs.get(id)?.title ?? "") : "";

function close() {
  open.value = false;
  submissions.close();
}
function dismiss() {
  if (busy.value) cancelled.value = true;
  if (results.value && !busy.value) notify(summaryText());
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
          @keydown.enter.prevent="search()"
        />
        <button type="button" :disabled="searching" @click="search()">
          {{ searching ? "搜索中…" : "在 B 站搜索" }}
        </button>
      </div>
      <ul v-if="hits" class="hit-list" data-search-hits>
        <li v-if="!hits.length" class="dialog-hint">没有搜到结果</li>
        <li v-for="hit in hits" :key="hit.bvid">
          <input
            v-model="chosen"
            type="checkbox"
            :value="hit.bvid"
            :aria-label="'选择 ' + hit.title"
            :disabled="collected.has(hit.bvid)"
          />
          <a
            :href="videoLink(hit.bvid)"
            target="_blank"
            rel="noreferrer"
            title="在 B 站打开"
            >{{ hit.title }}</a
          >
          <small>
            {{ hit.author }} · {{ hit.bvid
            }}{{ collected.has(hit.bvid) ? " · 已收录" : "" }}
          </small>
        </li>
      </ul>
      <button
        v-if="hits && !searchedFully"
        type="button"
        class="text-button"
        :disabled="searching"
        @click="search(false)"
      >
        搜索更多（扩大关键词与页数，约需数十秒）
      </button>
      <p class="dialog-hint">
        单 P 视频将直接关联到本曲；多 P 视频会按各分 P 的标题分别匹配。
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
    <label v-if="account.isAdmin" class="check-option"
      ><input
        v-model="reviewed"
        type="checkbox"
        name="reviewed"
      />直接标为已审核（仅管理员）</label
    >
    <p v-if="!song" class="dialog-hint">
      收录时会按视频标题自动关联曲库中曲名与演唱者均一致的歌曲；无法确定的资源同样会收录，可通过标题搜索，并在审核时归类。
    </p>
    <StatusMessage :text="progress" tone="muted" />
    <div v-if="pendingCandidates.length" class="candidates" data-candidates>
      <strong>以下资源在曲库中有同名歌曲，是否关联？</strong>
      <div v-for="item in pendingCandidates" :key="item.id" class="candidate">
        <a
          :href="videoLink(item.bvid, item.page)"
          target="_blank"
          rel="noreferrer"
          >{{ item.title }}</a
        >
        <div class="candidate-actions">
          <button
            v-for="choice in item.candidates"
            :key="choice.id"
            type="button"
            :data-attach-to="choice.id"
            :disabled="attaching === item.id"
            @click="attach(item, choice.id)"
          >
            关联到「{{ choice.title
            }}{{ choice.artist ? " · " + choice.artist : "" }}」
          </button>
          <button type="button" class="text-button" @click="skip(item)">
            不关联
          </button>
        </div>
      </div>
    </div>
    <div v-if="results" class="result-summary" data-submission-summary>
      新收录 {{ summary.created }} 个（已关联歌曲
      {{ summary.attached }} 个），此前已收录 {{ summary.exists }} 个，失败
      {{ summary.failed.length }} 个
      <ul v-if="results.length" class="result-list">
        <li v-for="(item, i) in results" :key="i" :data-status="item.status">
          <template v-if="item.status === 'failed'"
            >✕ {{ item.link }}：{{ item.message }}</template
          >
          <template v-else
            >{{ item.status === "created" ? "＋" : "＝" }}
            <a
              :href="videoLink(item.bvid, item.page)"
              target="_blank"
              rel="noreferrer"
              >{{ item.title }}</a
            >
            <small>{{
              item.songId || attached.get(item.id)
                ? "→ " + songTitle(item.songId || attached.get(item.id))
                : "未关联歌曲"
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
    gap: 6px;
    max-block-size: 16rem;
    overflow: auto;
    font-size: var(--text-small);
  }
  .hit-list li {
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
  .candidates,
  .result-summary {
    display: grid;
    gap: 6px;
    font-size: var(--text-small);
  }
  .candidate {
    display: grid;
    gap: 4px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
  }
  .candidate-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .result-list small {
    color: var(--muted);
  }
}
</style>
