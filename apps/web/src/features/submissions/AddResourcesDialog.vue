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
import { withAncestors } from "@/domain/catalog/categories.ts";
import { localId } from "@/domain/library/document.ts";
import { saveChanges } from "@/services/api/catalog-client.ts";

type Created = Exclude<PartResult, { status: "failed" }>;

const submissions = useSubmissionStore(),
  account = useAccountStore(),
  catalog = useCatalogStore(),
  notify = useNotice();
const song = submissions.adding?.song;
// 「添加」弹窗两栏：添加资源，或单独新建一首歌（还没有资源也可以先建好）
const mode = ref<"resources" | "song">("resources");
const newSong = ref({ title: "", artist: "", aliases: "" });
const categoryIds = ref<string[]>([]);
// 分类，新建时可以直接勾上
const categoryNodes = computed(() => catalog.index.tree);
/** 勾选分类时连同上级一起勾上；取消只取消这一个 */
function chooseCategory(event: Event, id: string) {
  if (!(event.currentTarget instanceof HTMLInputElement)) return;
  categoryIds.value = event.currentTarget.checked
    ? withAncestors(categoryIds.value, id, catalog.index.categories)
    : categoryIds.value.filter((item) => item !== id);
}
const fold = (value: string) => value.normalize("NFKC").trim().toLowerCase();
// 曲名与演唱者都相同的歌已经有了，就不再建
const duplicate = computed(() => {
  const title = fold(newSong.value.title),
    artist = fold(newSong.value.artist);
  if (!title) return null;
  return (
    catalog.saved.songs.find(
      (item) =>
        item.status !== "excluded" &&
        fold(item.title) === title &&
        fold(item.artist) === artist,
    ) ?? null
  );
});
const songDirty = computed(() =>
  Boolean(
    newSong.value.title ||
    newSong.value.artist ||
    newSong.value.aliases ||
    categoryIds.value.length,
  ),
);

async function createSong() {
  const title = newSong.value.title.trim();
  if (!title) {
    error.value = "请填写曲名";
    return;
  }
  if (duplicate.value) {
    error.value = "曲库里已有这首歌";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await saveChanges([
      {
        type: "song.create",
        id: localId("s"),
        data: {
          title,
          artist: newSong.value.artist.trim(),
          aliases: newSong.value.aliases
            .split(/[\n、]/)
            .map((alias) => alias.trim())
            .filter(Boolean),
          categoryIds: categoryIds.value,
        },
      },
    ]);
    await catalog.reload();
    notify("已新建歌曲「" + title + "」");
    close();
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
  }
}
const open = ref(true),
  text = ref(""),
  // 所有人收录的默认都是未审核；只有管理员能勾选直接算已审核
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
    rejected: list.filter((item) => item.status === "rejected").length,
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
  if (mode.value === "song") return createSong();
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
    !summary.value.rejected &&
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

const songTitle = (id: string | null | undefined) =>
  id ? (catalog.index.songs.get(id)?.title ?? "") : "";

/** 结果页上的「继续添加」：清空本次结果，回到输入 */
function again() {
  results.value = null;
  attached.value = new Map();
  text.value = "";
  chosen.value = [];
  progress.value = error.value = "";
}

const statusLabel = {
  created: "新收录",
  exists: "已收录",
  rejected: "已排除",
  failed: "失败",
};
const linkedSong = (item: Created) =>
  item.songId || attached.value.get(item.id) || "";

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
    :title="song ? '为「' + song.title + '」找资源' : '添加'"
    form-action="#add-resources"
    wide
    :dirty="(Boolean(text || chosen.length) || songDirty) && !results"
    :protect="busy"
    data-add-resources-dialog
    @dismiss="dismiss"
    @submit="submit"
  >
    <div
      v-if="!song && !results"
      class="mode-tabs"
      role="tablist"
      aria-label="添加什么"
    >
      <button
        type="button"
        role="tab"
        data-add-mode="resources"
        :aria-selected="mode === 'resources'"
        @click="mode = 'resources'"
      >
        添加资源
      </button>
      <button
        type="button"
        role="tab"
        data-add-mode="song"
        :aria-selected="mode === 'song'"
        @click="mode = 'song'"
      >
        新建歌曲
      </button>
    </div>
    <template v-if="mode === 'song' && !song">
      <div class="song-fields">
        <label class="dialog-field"
          >曲名<input
            v-model="newSong.title"
            name="songTitle"
            required
            autocomplete="off"
        /></label>
        <label class="dialog-field"
          >演唱者（多位以「、」分隔）<input
            v-model="newSong.artist"
            name="songArtist"
            autocomplete="off"
        /></label>
      </div>
      <label class="dialog-field"
        >别名（可选，以「、」分隔）<input
          v-model="newSong.aliases"
          name="songAliases"
          autocomplete="off"
          placeholder="其他语言的曲名、常见写法"
      /></label>
      <fieldset v-if="categoryNodes.length" class="category-field">
        <legend>分类（可选，勾选时连同上级一起勾上）</legend>
        <label
          v-for="node in categoryNodes"
          :key="node.category.id"
          class="category-chip"
          :style="{ marginInlineStart: node.depth * 16 + 'px' }"
          :data-checked="categoryIds.includes(node.category.id) || undefined"
          ><input
            type="checkbox"
            :data-new-song-category="node.category.id"
            :checked="categoryIds.includes(node.category.id)"
            @change="chooseCategory($event, node.category.id)"
          />{{ node.category.name }}</label
        >
      </fieldset>
      <p v-if="duplicate" class="dialog-hint bad" data-duplicate-song>
        曲库里已有「{{ duplicate.title
        }}{{ duplicate.artist ? " – " + duplicate.artist : "" }}」，不用再建
      </p>
      <p v-else class="dialog-hint">
        原唱和翻唱按「曲名 +
        演唱者」分成两首。新建后可以在这首歌上「找资源」，其他标签在编辑模式里加。
      </p>
    </template>
    <template v-else-if="!results">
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
        <ul v-if="hits" class="rows hit-list" data-search-hits>
          <li v-if="!hits.length" class="empty">没有搜到结果</li>
          <li v-for="hit in hits" :key="hit.bvid" class="row">
            <input
              v-model="chosen"
              type="checkbox"
              :value="hit.bvid"
              :aria-label="'选择 ' + hit.title"
              :disabled="collected.has(hit.bvid)"
            />
            <div class="row-main">
              <a
                class="row-title"
                :href="videoLink(hit.bvid)"
                target="_blank"
                rel="noreferrer"
                :title="hit.title"
                >{{ hit.title }}</a
              >
              <span class="row-meta">{{ hit.author }} · {{ hit.bvid }}</span>
            </div>
            <span v-if="collected.has(hit.bvid)" class="pill">已收录</span>
          </li>
        </ul>
        <button
          v-if="hits && !searchedFully"
          type="button"
          class="text-button more"
          :disabled="searching"
          @click="search(false)"
        >
          搜索更多（扩大关键词与页数，约需数十秒）
        </button>
      </template>
      <label class="dialog-field"
        >{{ song ? "或粘贴链接" : "视频、合集、收藏夹或 UP 主链接，每行一个"
        }}<textarea
          v-model="text"
          name="links"
          :rows="song ? 2 : 5"
          placeholder="https://www.bilibili.com/video/BV…&#10;BV1xx411c7mD"
        ></textarea>
      </label>
      <p class="dialog-hint">
        {{
          song
            ? "单 P 视频将直接关联到本曲；多 P 视频会按各分 P 的标题分别匹配。"
            : "收录时会按视频标题自动关联曲库中曲名与演唱者均一致的歌曲；无法确定的资源同样会收录，可通过标题搜索，并在审核时归类。"
        }}
      </p>
    </template>

    <template v-else>
      <div class="stats" data-submission-summary>
        <span
          ><b>{{ summary.created }}</b
          >新收录</span
        >
        <span
          ><b>{{ summary.attached }}</b
          >已关联歌曲</span
        >
        <span
          ><b>{{ summary.exists }}</b
          >此前已收录</span
        >
        <span v-if="summary.rejected" class="bad"
          ><b>{{ summary.rejected }}</b
          >此前已被排除</span
        >
        <span :class="{ bad: summary.failed.length }"
          ><b>{{ summary.failed.length }}</b
          >失败</span
        >
      </div>
      <StatusMessage :text="progress" tone="muted" />
      <ul class="rows result-list">
        <li
          v-for="(item, i) in results"
          :key="i"
          class="result"
          :data-status="item.status"
        >
          <div class="row">
            <span class="pill" :data-tone="item.status">{{
              statusLabel[item.status]
            }}</span>
            <div class="row-main">
              <template v-if="item.status === 'failed'">
                <span class="row-title" :title="item.link">{{
                  item.link
                }}</span>
                <span class="row-meta bad">{{ item.message }}</span>
              </template>
              <template v-else>
                <a
                  class="row-title"
                  :href="videoLink(item.bvid, item.page)"
                  target="_blank"
                  rel="noreferrer"
                  :title="item.title"
                  >{{ item.title }}</a
                >
                <span v-if="item.status === 'rejected'" class="row-meta bad"
                  >此前已被管理员排除，不会重新收录</span
                >
                <span v-else class="row-meta">{{
                  linkedSong(item)
                    ? "关联到「" + songTitle(linkedSong(item)) + "」"
                    : "未关联歌曲"
                }}</span>
              </template>
            </div>
          </div>
          <div
            v-if="pendingCandidates.some((pending) => pending === item)"
            class="candidates"
            data-candidates
          >
            <span class="candidates-label">曲库中有同名歌曲，是否关联？</span>
            <div
              v-for="choice in (item as Created).candidates"
              :key="choice.id"
              class="choice"
            >
              <span class="choice-name"
                >{{ choice.title
                }}<small v-if="choice.artist">{{ choice.artist }}</small></span
              >
              <button
                type="button"
                :data-attach-to="choice.id"
                :disabled="attaching === (item as Created).id"
                @click="attach(item as Created, choice.id)"
              >
                关联
              </button>
            </div>
          </div>
        </li>
      </ul>
    </template>
    <StatusMessage :text="error" tone="error" />

    <template #actions>
      <template v-if="results && !busy">
        <button type="button" data-add-again @click="again">继续添加</button>
        <button type="button" class="primary-button" @click="dismiss">
          完成
        </button>
      </template>
      <template v-else>
        <button type="button" @click="dismiss">
          {{ busy ? "停止" : "取消" }}
        </button>
        <button
          v-if="mode === 'song' && !song"
          type="submit"
          data-create-song
          :disabled="busy || !newSong.title.trim() || Boolean(duplicate)"
        >
          {{ busy ? "新建中…" : "新建歌曲" }}
        </button>
        <button v-else type="submit" :disabled="busy">
          {{ busy ? "收录中…" : "收录" }}
        </button>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .mode-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--subtle);
  }
  .mode-tabs > button {
    min-block-size: 30px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--secondary);
  }
  .mode-tabs > button[aria-selected="true"] {
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.08);
  }
  .song-fields {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .category-field {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    max-block-size: 240px;
    overflow: auto;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .category-field legend {
    margin-block-end: 6px;
    padding: 0;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .category-chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--secondary);
    font-size: var(--text-small);
    cursor: pointer;
  }
  .category-chip input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .category-chip[data-checked] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .category-chip:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .dialog-hint.bad {
    color: var(--danger);
  }
  @media (max-width: 560px) {
    .song-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .search-row {
    display: flex;
    gap: 8px;
  }
  .search-row input {
    flex: 1;
    min-inline-size: 0;
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    max-block-size: 18rem;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
  }
  .rows > li + li {
    border-block-start: 1px solid var(--line);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    min-inline-size: 0;
  }
  .row-main {
    display: grid;
    flex: 1;
    min-inline-size: 0;
    gap: 2px;
  }
  .row-title {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--ink);
    text-decoration: none;
  }
  a.row-title:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .row-meta {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty {
    padding: 10px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .pill {
    flex: none;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .pill[data-tone="created"] {
    color: var(--accent);
  }
  .pill[data-tone="failed"],
  .pill[data-tone="rejected"] {
    color: var(--danger);
  }
  .bad {
    color: var(--danger);
  }
  .more {
    justify-self: start;
    padding-inline: 0;
    font-size: var(--text-small);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .stats b {
    margin-inline-end: 4px;
    color: var(--ink);
    font-size: var(--text-title);
  }
  .stats .bad b {
    color: var(--danger);
  }
  .candidates {
    display: grid;
    gap: 6px;
    margin: 0 10px 10px;
    padding: 8px 10px;
    border: 1px dashed var(--line);
    border-radius: var(--control-radius);
  }
  .candidates-label {
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .choice-name {
    display: grid;
    flex: 1;
    min-inline-size: 0;
  }
  .choice-name small {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
  }
  .choice button {
    flex: none;
  }
}
</style>
