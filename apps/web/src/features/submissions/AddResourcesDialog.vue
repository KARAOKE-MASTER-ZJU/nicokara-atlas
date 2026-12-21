<script setup lang="ts">
import { computed, ref, useTemplateRef } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import TagInput from "@/components/ui/TagInput.vue";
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
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useSubmissionStore } from "./submission-store.ts";
import SongCandidates from "./SongCandidates.vue";
import { withAncestors } from "@/domain/catalog/categories.ts";
import type { CategoryNode } from "@/domain/catalog/categories.ts";
import { foldText, matchesTerms, searchTerms } from "@/domain/catalog/text.ts";
import { formatArtists } from "@/domain/catalog/credits.ts";
import { normalizeTagList } from "@/domain/library/tag-list.ts";
import { localId } from "@/domain/library/document.ts";
import { saveChanges } from "@/services/api/catalog-client.ts";

const submissions = useSubmissionStore(),
  account = useAccountStore(),
  catalog = useCatalogStore(),
  notify = useNotice();
const song = submissions.adding?.song;
const prefill = submissions.adding?.prefill;
const fold = (value: string) => value.normalize("NFKC").trim().toLowerCase();
function resolveCategoryPaths(paths: readonly (readonly string[])[]) {
  const nodes = catalog.index.tree;
  let chosen: string[] = [];
  for (const path of paths) {
    let parentId: string | null = null;
    for (const segment of path) {
      const target = fold(segment);
      const match = nodes.find(
        (node) =>
          node.parentId === parentId &&
          (fold(node.category.name) === target ||
            node.category.aliases.some((alias) => fold(alias) === target)),
      );
      if (!match) break;
      parentId = match.category.id;
      chosen = withAncestors(
        chosen,
        match.category.id,
        catalog.index.categories,
      );
    }
  }
  return chosen;
}
const prefillLink = computed(() => {
  const note = prefill?.note?.trim();
  return note && /^https?:\/\//i.test(note) ? note : "";
});
const initialSong = {
  title: prefill?.title ?? "",
  artists: normalizeTagList(prefill?.artists ?? []),
  aliases: normalizeTagList(prefill?.aliases ?? []),
};
const initialCategoryIds = prefill
  ? resolveCategoryPaths(prefill.categories)
  : [];
// 「添加」弹窗两栏：添加资源，或单独新建一首歌（还没有资源也可以先建好）
const mode = ref<"resources" | "song">(prefill ? "song" : "resources");
const newSong = ref({
  title: initialSong.title,
  artists: [...initialSong.artists],
  aliases: [...initialSong.aliases],
});
const artistsDraft = ref("");
const aliasesDraft = ref("");
const artistsField = useTemplateRef("artistsField");
const aliasesField = useTemplateRef("aliasesField");
const pendingArtists = computed(() =>
  normalizeTagList(
    artistsDraft.value.trim()
      ? [...newSong.value.artists, artistsDraft.value]
      : newSong.value.artists,
  ),
);
const categoryIds = ref<string[]>([...initialCategoryIds]);
// 分类，新建时可以直接勾上
const categoryNodes = computed(() => catalog.index.tree);
// 分类多时才给搜索框；搜索时只列命中的分类和它们的上级，并且总是展开
const categorySearchable = computed(() => categoryNodes.value.length > 8);
const categoryQuery = ref("");
const categoryTerms = computed(() =>
  categorySearchable.value ? searchTerms(categoryQuery.value) : [],
);
const collapsedCategories = ref(new Set<string>());
function toggleCategoryBranch(id: string) {
  const next = new Set(collapsedCategories.value);
  if (!next.delete(id)) next.add(id);
  collapsedCategories.value = next;
}
const categoryOpen = (node: CategoryNode) =>
  !!categoryTerms.value.length ||
  !collapsedCategories.value.has(node.category.id);
/** 列出的分类：搜索时是命中的和它们的上级，不搜时去掉收起来的上级下面那些 */
const shownCategories = computed(() => {
  const nodes = categoryNodes.value,
    terms = categoryTerms.value;
  if (terms.length) {
    const parents = new Map(
        nodes.map((node) => [node.category.id, node.parentId]),
      ),
      keep = new Set<string>();
    for (const node of nodes) {
      const { name, aliases } = node.category;
      if (!matchesTerms([name, ...aliases].map(foldText), terms)) continue;
      let at: string | null = node.category.id;
      while (at && !keep.has(at)) {
        keep.add(at);
        at = parents.get(at) ?? null;
      }
    }
    return nodes.filter((node) => keep.has(node.category.id));
  }
  let hiddenBelow: number | null = null;
  return nodes.filter((node) => {
    if (hiddenBelow !== null && node.depth > hiddenBelow) return false;
    hiddenBelow =
      node.hasChildren && collapsedCategories.value.has(node.category.id)
        ? node.depth
        : null;
    return true;
  });
});
const categoryBranched = computed(() =>
  categoryNodes.value.some((node) => node.hasChildren),
);
/** 收起来的上级里有已选的下级：名字旁点一个小圆点 */
const hiddenChosen = computed(() => {
  const marked = new Set<string>();
  if (categoryTerms.value.length) return marked;
  const nodes = categoryNodes.value;
  nodes.forEach((node, index) => {
    if (!node.hasChildren || !collapsedCategories.value.has(node.category.id))
      return;
    for (const below of nodes.slice(index + 1)) {
      if (below.depth <= node.depth) break;
      if (categoryIds.value.includes(below.category.id)) {
        marked.add(node.category.id);
        break;
      }
    }
  });
  return marked;
});
// 已选的分类按树的顺序列在框顶，自动勾上的上级滚出视野也看得到
const chosenCategories = computed(() =>
  categoryNodes.value
    .filter((node) => categoryIds.value.includes(node.category.id))
    .map((node) => node.category),
);
/** 勾选分类时连同上级一起勾上；取消只取消这一个 */
function chooseCategory(event: Event, id: string) {
  if (!(event.currentTarget instanceof HTMLInputElement)) return;
  categoryIds.value = event.currentTarget.checked
    ? withAncestors(categoryIds.value, id, catalog.index.categories)
    : categoryIds.value.filter((item) => item !== id);
}
const dropCategory = (id: string) =>
  (categoryIds.value = categoryIds.value.filter((item) => item !== id));
// 曲名与演唱者都相同的歌已经有了，就不再建
const duplicate = computed(() => {
  const title = fold(newSong.value.title),
    artists = pendingArtists.value.map(fold);
  if (!title) return null;
  return (
    catalog.saved.songs.find(
      (item) =>
        item.status !== "excluded" &&
        fold(item.title) === title &&
        item.artists.length === artists.length &&
        item.artists.every((name, i) => fold(name) === artists[i]),
    ) ?? null
  );
});
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);
const songDirty = computed(
  () =>
    newSong.value.title !== initialSong.title ||
    !sameList(newSong.value.artists, initialSong.artists) ||
    !sameList(newSong.value.aliases, initialSong.aliases) ||
    !!artistsDraft.value.trim() ||
    !!aliasesDraft.value.trim() ||
    categoryIds.value.length !== initialCategoryIds.length ||
    categoryIds.value.some((id, index) => id !== initialCategoryIds[index]),
);

async function createSong() {
  if (artistsField.value && !artistsField.value.commit()) {
    error.value = "演唱者单条最多 200 字，最多 50 项";
    artistsField.value.focus();
    return;
  }
  if (aliasesField.value && !aliasesField.value.commit()) {
    error.value = "别名单条最多 200 字，最多 50 项";
    aliasesField.value.focus();
    return;
  }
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
          artists: normalizeTagList(newSong.value.artists),
          aliases: normalizeTagList(newSong.value.aliases),
          categoryIds: categoryIds.value,
          ...(prefill?.ref ? { externalRef: prefill.ref } : {}),
          ...(prefill?.note ? { note: prefill.note } : {}),
        },
      },
    ]);
    void catalog.reload();
    notify("已新建歌曲「" + title + "」");
    try {
      await prefill?.onCreated?.();
    } catch {
      // 歌曲已经保存，刷新导入明细出错由导入页自行提示
    }
    close();
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
  }
}
const open = ref(true),
  text = ref(""),
  busy = ref(false),
  cancelled = ref(false),
  progress = ref(""),
  error = ref("");
// 收录结果。有值时弹窗显示第二步「收录结果」：资源已经入库，都还没挂歌
const results = ref<PartResult[] | null>(null);
// 第二步里每个新收录资源选中的歌：资源 id → 歌曲 id，null 表示不挂
const selections = ref<Record<string, string | null>>({});
const linking = ref(false);

// 为指定歌曲找资源：先在 B 站搜索，勾选后提交
const keyword = ref(
  song ? [song.title, song.artists.join("、")].join(" ").trim() : "",
);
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
  const rows = results.value ?? [];
  return {
    created: rows.filter((row) => row.status === "created").length,
    exists: rows.filter((row) => row.status === "exists").length,
    rejected: rows.filter((row) => row.status === "rejected").length,
    failed: rows.filter((row) => row.status === "failed").length,
  };
});

const associations = computed(() =>
  (results.value ?? []).flatMap((row) => {
    if (row.status !== "created") return [];
    const songId = selections.value[row.id];
    return songId
      ? [
          {
            type: "video.update" as const,
            id: row.id,
            expected: row.updatedAt,
            data: { songId },
          },
        ]
      : [];
  }),
);

/** 第二步的「关联」：把选了歌的资源一次写入；失败时停在这一页，选择保留 */
async function associate() {
  const changes = associations.value;
  if (!changes.length || linking.value) return;
  linking.value = true;
  error.value = "";
  try {
    await saveChanges(changes);
    void catalog.reload();
    notify("已关联 " + changes.length + " 个资源");
    close();
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    linking.value = false;
  }
}

async function submit() {
  if (busy.value || linking.value) return;
  if (results.value) return associate();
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
    }
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
    progress.value = cancelled.value ? "已停止" : "";
  }
  if (!collectedResults.length) {
    if (!error.value && !cancelled.value) error.value = "没有可添加的视频";
    return;
  }
  // 同一个分 P 可能既在合集里又被单独贴了链接：只列一行，保留新收录的那条
  const unique = new Map<string, PartResult>();
  for (const item of collectedResults) {
    const key = item.status === "failed" ? "failed:" + item.link : item.id;
    if (!unique.has(key) || item.status === "created") unique.set(key, item);
  }
  results.value = [...unique.values()];
  selections.value = Object.fromEntries(
    results.value.flatMap((item) =>
      item.status === "created" ? [[item.id, item.suggestedSongId]] : [],
    ),
  );
  if (summary.value.created) void catalog.reload();
}

/** 第二步的「继续添加」：回到输入；没点「关联」的选择作废，资源保持不挂 */
function again() {
  results.value = null;
  selections.value = {};
  text.value = "";
  chosen.value = [];
  progress.value = error.value = "";
}

function close() {
  open.value = false;
  submissions.close();
}
</script>

<template>
  <AppDialog
    v-model="open"
    :title="
      results
        ? '收录结果'
        : song
          ? '为「' + song.title + '」找资源'
          : prefill
            ? '新建歌曲'
            : '添加'
    "
    form-action="#add-resources"
    wide
    :dirty="(Boolean(text || chosen.length) || songDirty) && !results"
    :pending="linking || busy"
    :protect="associations.length > 0"
    :data-association-page="results ? '' : undefined"
    data-add-resources-dialog
    @dismiss="close"
    @submit="submit"
  >
    <div
      v-if="!song && !prefill && !results"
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
      <div v-if="prefill" class="source-banner" data-prefill-source>
        <div class="source-banner-left">
          <strong>{{ prefill.sourceName }}</strong>
          <span class="source-tag">{{ prefill.kindLabel }}</span>
          <code>{{ prefill.ref }}</code>
        </div>
        <a
          v-if="prefillLink"
          :href="prefillLink"
          target="_blank"
          rel="noreferrer"
          >查看来源页<AtlasIcon name="arrow-up-right"
        /></a>
      </div>
      <div class="song-fields">
        <label class="dialog-field"
          >曲名<input
            v-model="newSong.title"
            name="songTitle"
            autocomplete="off"
        /></label>
        <TagInput
          ref="artistsField"
          v-model="newSong.artists"
          v-model:draft="artistsDraft"
          label="演唱者"
          name="songArtists"
          sortable
          :needed="prefill?.needArtists && !pendingArtists.length"
        />
      </div>
      <TagInput
        ref="aliasesField"
        v-model="newSong.aliases"
        v-model:draft="aliasesDraft"
        label="别名（可选）"
        name="songAliases"
      />
      <fieldset v-if="categoryNodes.length" class="category-field">
        <legend>
          分类（可选）<span class="category-sub"
            >勾选下级时自动带上上级，可单独移除</span
          >
        </legend>
        <div class="category-picker">
          <div
            v-if="chosenCategories.length"
            class="category-chosen"
            data-chosen-categories
          >
            <div class="chosen-chips">
              <span
                v-for="category in chosenCategories"
                :key="category.id"
                class="chosen-chip"
                :title="category.name"
                ><span class="chosen-name">{{ category.name }}</span
                ><button
                  type="button"
                  :aria-label="'去掉：' + category.name"
                  :data-unchoose-category="category.id"
                  @click="dropCategory(category.id)"
                >
                  <AtlasIcon name="close" /></button
              ></span>
            </div>
            <button
              type="button"
              class="chosen-clear"
              data-clear-categories
              @click="categoryIds = []"
            >
              清空
            </button>
          </div>
          <label v-if="categorySearchable" class="category-search"
            ><AtlasIcon name="search" /><input
              v-model="categoryQuery"
              type="text"
              name="categoryQuery"
              autocomplete="off"
              placeholder="搜索分类…"
              aria-label="搜索分类"
          /></label>
          <div class="category-tree">
            <div
              v-for="node in shownCategories"
              :key="node.category.id"
              class="category-row"
              :style="{ '--depth': node.depth }"
              :data-checked="
                categoryIds.includes(node.category.id) || undefined
              "
            >
              <span
                v-for="level in node.depth"
                :key="level"
                class="tree-guide"
                :style="{ '--level': level - 1 }"
                aria-hidden="true"
              ></span>
              <button
                v-if="node.hasChildren"
                type="button"
                class="branch-toggle"
                :aria-expanded="categoryOpen(node)"
                :aria-label="
                  (categoryOpen(node) ? '收起：' : '展开：') +
                  node.category.name
                "
                :disabled="!!categoryTerms.length"
                @click="toggleCategoryBranch(node.category.id)"
              >
                <AtlasIcon name="chevron" />
              </button>
              <span
                v-else-if="categoryBranched"
                class="branch-spacer"
                aria-hidden="true"
              ></span>
              <label class="category-option" :title="node.category.name"
                ><input
                  type="checkbox"
                  :data-new-song-category="node.category.id"
                  :checked="categoryIds.includes(node.category.id)"
                  @change="chooseCategory($event, node.category.id)" /><span
                  class="category-name"
                  >{{ node.category.name }}</span
                ><span
                  v-if="hiddenChosen.has(node.category.id)"
                  class="collapsed-dot"
                  title="收起的下级里有已选项"
                ></span
              ></label>
            </div>
            <p v-if="!shownCategories.length" class="category-empty">
              没有匹配的分类
            </p>
          </div>
        </div>
      </fieldset>
      <p v-if="duplicate" class="dialog-hint bad" data-duplicate-song>
        曲库里已有「{{ duplicate.title
        }}{{
          duplicate.artists.length
            ? " – " + formatArtists(duplicate.artists)
            : ""
        }}」，不用再建
      </p>
      <p v-else class="dialog-hint">
        原唱和翻唱按「曲名 +
        演唱者」分成两首。新建后可以在这首歌上「找资源」，分类和关键词在编辑模式里也可以修改。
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
              <div class="row-meta">
                <span
                  v-if="hit.author"
                  class="row-author"
                  :title="hit.author"
                  >{{ hit.author }}</span
                >
                <span class="row-bvid" :title="hit.bvid">{{ hit.bvid }}</span>
              </div>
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
    </template>

    <template v-else>
      <div class="stats" data-submission-summary>
        <span v-if="summary.created" class="stat-item stat-ok"
          ><AtlasIcon name="check" /><b>{{ summary.created }}</b
          >已添加</span
        >
        <span v-if="summary.exists" class="stat-item stat-muted"
          ><b>{{ summary.exists }}</b
          >已收录</span
        >
        <span v-if="summary.rejected" class="stat-item stat-muted"
          ><b>{{ summary.rejected }}</b
          >已排除</span
        >
        <span v-if="summary.failed" class="stat-item bad"
          ><b>{{ summary.failed }}</b
          >读取失败</span
        >
      </div>
      <ul class="association-list">
        <li
          v-for="item in results"
          :key="item.status === 'failed' ? 'failed:' + item.link : item.id"
          class="item-row"
          :class="{ 'is-muted': item.status !== 'created' }"
          :data-status="item.status"
        >
          <div class="item-top">
            <div class="item-title-wrap">
              <span
                v-if="item.status !== 'failed' && item.multipart"
                class="part-badge"
                >P{{ item.page }}</span
              >
              <span
                v-if="item.status === 'failed'"
                class="item-title"
                :title="item.link"
                >{{ item.link }}</span
              >
              <a
                v-else
                class="item-title"
                :href="videoLink(item.bvid, item.page)"
                target="_blank"
                rel="noreferrer"
                :title="item.title"
                >{{ item.title }}</a
              >
            </div>
            <span
              v-if="item.status !== 'created'"
              class="tag"
              :class="{ 'is-danger': item.status === 'failed' }"
              >{{
                item.status === "failed"
                  ? "读取失败"
                  : item.status === "exists"
                    ? "已收录"
                    : "已排除"
              }}</span
            >
          </div>
          <span v-if="item.status === 'failed'" class="error-text">{{
            item.message
          }}</span>
          <SongCandidates
            v-else-if="item.status === 'created'"
            :model-value="selections[item.id] ?? null"
            :candidates="item.candidates"
            :disabled="linking"
            @update:model-value="selections[item.id] = $event"
          />
        </li>
      </ul>
    </template>
    <StatusMessage :text="progress" tone="muted" />
    <StatusMessage :text="error" tone="error" />

    <template #actions>
      <template v-if="results">
        <button
          type="button"
          class="add-again"
          data-add-again
          :disabled="linking"
          @click="again"
        >
          继续添加
        </button>
        <button
          v-if="associations.length"
          type="submit"
          class="primary-button"
          :disabled="linking"
        >
          关联 ({{ associations.length }})
        </button>
        <button
          v-else
          type="button"
          class="primary-button"
          :disabled="linking"
          @click="close"
        >
          {{ summary.created ? "完成" : "关闭" }}
        </button>
      </template>
      <template v-else>
        <button
          type="button"
          :disabled="busy && (mode === 'song' || cancelled)"
          @click="busy ? (cancelled = true) : close()"
        >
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
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
    gap: 12px;
  }
  .category-field {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .category-field legend {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    inline-size: 100%;
    margin-block-end: 6px;
    padding: 0;
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .category-sub {
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
  }
  /* 已选条、搜索、分类树收在同一个框里 */
  .category-picker {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-inline-size: 0;
    border: 1px solid var(--field-line);
    border-radius: var(--control-radius);
    background: var(--surface);
    overflow: hidden;
  }
  /* 已选：按树的顺序，自动勾上的上级也在这里，没选时不显示 */
  .category-chosen {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 10px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
  }
  .chosen-chips {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    gap: 5px;
    min-inline-size: 0;
  }
  .chosen-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-inline-size: 100%;
    block-size: 24px;
    padding-inline: 8px 5px;
    border: 1px solid var(--accent-border);
    border-radius: 5px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
  }
  .chosen-name {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chosen-chip button {
    flex: none;
    display: inline-grid;
    place-items: center;
    inline-size: 16px;
    block-size: 16px;
    min-block-size: 0;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    opacity: 0.72;
  }
  .chosen-chip button:hover {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    opacity: 1;
  }
  .chosen-chip svg {
    inline-size: 11px;
    block-size: 11px;
  }
  .chosen-clear {
    flex: none;
    block-size: 24px;
    min-block-size: 0;
    padding: 0 2px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }
  .chosen-clear:hover {
    color: var(--ink);
  }
  /* 分类多时的搜索：框里一条，不再套一层边框 */
  .category-search {
    position: relative;
    display: flex;
    align-items: center;
    border-block-end: 1px solid var(--line);
  }
  .category-search svg {
    position: absolute;
    inset-inline-start: 10px;
    inline-size: 13.5px;
    block-size: 13.5px;
    color: color-mix(in srgb, var(--muted) 65%, var(--surface));
    pointer-events: none;
  }
  .category-search input {
    inline-size: 100%;
    block-size: 33px;
    min-block-size: 0;
    padding: 0 10px 0 30px;
    border: 0;
    border-radius: 0;
    outline: 0;
    background: transparent;
    color: var(--ink);
    font-size: 12.5px;
    font-weight: 400;
  }
  /* 和侧栏的分类树同一套：箭头、16px 缩进、引导线，勾上的行浅品红底 */
  .category-tree {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    gap: 1px;
    max-block-size: 172px;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    padding: 4px;
  }
  .category-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    min-block-size: 31px;
    padding: 3px 8px 3px calc(6px + var(--depth, 0) * 16px);
    border-radius: 5px;
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 400;
  }
  .category-row:hover:not([data-checked]) {
    background: var(--hover);
  }
  .category-row[data-checked] {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .category-row:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .tree-guide {
    position: absolute;
    inset-block: -1px;
    inset-inline-start: calc(14px + var(--level) * 16px);
    inline-size: 1px;
    background: var(--line);
    pointer-events: none;
  }
  .branch-toggle,
  .branch-spacer {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 16px;
    block-size: 20px;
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
  .category-row[data-checked] .branch-toggle {
    color: var(--accent);
  }
  .branch-toggle svg {
    inline-size: 13.5px;
    block-size: 13.5px;
    transition: transform 160ms var(--ease-out);
  }
  .branch-toggle[aria-expanded="false"] svg {
    transform: rotate(-90deg);
  }
  .category-option {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-inline-size: 0;
    align-self: stretch;
    cursor: pointer;
  }
  .category-option input {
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
  .category-option input:checked {
    border-color: var(--accent);
    background: var(--accent)
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3.5 8 3 3 6-6'/%3E%3C/svg%3E")
      center / 11px no-repeat;
  }
  .category-option input:focus-visible {
    outline: none;
  }
  .category-name {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .collapsed-dot {
    flex: none;
    inline-size: 6px;
    block-size: 6px;
    margin-inline-start: -3px;
    border-radius: 999px;
    background: var(--accent);
  }
  .category-empty {
    margin: 0;
    padding: 8px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .dialog-hint.bad {
    color: var(--danger);
  }
  .source-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 12px;
    padding: 9px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--subtle);
    font-size: var(--text-small);
    color: var(--secondary);
  }
  .source-banner-left {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    min-inline-size: 0;
  }
  .source-tag {
    flex: none;
    padding: 1px 7px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--warning) 10%, var(--surface));
    color: var(--warning);
    font-size: 0.72rem;
    font-weight: 500;
  }
  .source-banner code {
    font-family:
      ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.75rem;
    color: var(--muted);
  }
  .source-banner a {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 0.78rem;
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
    text-decoration-color: color-mix(in srgb, var(--accent) 45%, transparent);
    white-space: nowrap;
  }
  .source-banner a:hover {
    color: var(--accent-hover);
    text-decoration-color: currentColor;
  }
  .source-banner a svg {
    inline-size: 13px;
    block-size: 13px;
  }
  .field-needed input {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent-soft) 35%, var(--surface));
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
    grid-template-columns: minmax(0, 1fr);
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
    grid-template-columns: minmax(0, 1fr);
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
    display: flex;
    align-items: center;
    min-inline-size: 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .row-author {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .row-bvid {
    flex: 0 999999 auto;
    min-inline-size: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .row-author + .row-bvid::before {
    content: "·";
    margin-inline: 7px;
    color: var(--field-line);
    font-family: var(--font);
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
  .more {
    justify-self: start;
    padding-inline: 0;
    font-size: var(--text-small);
  }
  .stats {
    color: var(--secondary);
    font-size: 13px;
    flex: none;
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 6px 16px;
    padding: 14px 20px 12px;
  }
  .stats b {
    margin-right: 4px;
    color: var(--ink);
    font-size: 14.5px;
    font-weight: 700;
  }
  .stat-item {
    display: inline-flex;
    align-items: baseline;
  }
  .stat-ok {
    color: var(--success);
    font-weight: 500;
  }
  .stat-ok svg {
    width: 14px;
    height: 14px;
    margin-right: 5px;
    flex: none;
    align-self: center;
    transform: translateY(0.5px);
  }
  .stat-ok b {
    color: var(--success);
  }
  .stat-muted {
    color: var(--muted);
  }
  .stat-muted b {
    color: var(--secondary);
    font-weight: 600;
  }
  .stats .bad b,
  .stats .bad {
    color: var(--danger);
  }

  .association-list {
    list-style: none;
    padding: 0;
    margin: 0;
    overflow: auto;
    min-block-size: 0;
    border-block-start: 1px solid var(--line);
    background: var(--surface);
  }
  .item-row {
    padding: 12px 20px;
    border-bottom: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .item-row:last-child {
    border-bottom: 0;
  }

  .item-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .item-title-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 6px;
    overflow: hidden;
  }
  .item-title {
    text-decoration: none;
    color: var(--ink);
    font-size: 13.5px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item-row.is-muted .item-title {
    color: var(--muted);
    font-weight: 400;
  }
  .part-badge {
    flex: none;
    font-size: 12px;
    color: var(--muted);
    font-weight: 600;
  }

  .tag {
    flex: none;
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }
  .tag.is-danger {
    color: var(--danger);
  }

  a.item-title:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .error-text {
    color: var(--danger);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .add-again {
    border-color: transparent;
    background: transparent;
    color: var(--secondary);
    padding-inline: 8px;
    margin-inline-start: -8px;
  }
  .add-again:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  :global([data-association-page] .dialog-body) {
    min-block-size: 0;
    overflow: hidden;
    padding: 0;
    gap: 0;
  }
  :global([data-association-page] .status-message) {
    padding: 10px 20px;
    border-block-start: 1px solid var(--line);
  }
  :global([data-association-page] .dialog-foot) {
    justify-content: space-between;
    background: var(--surface);
  }
  @media (max-width: 560px) {
    .stats {
      padding: 11px 14px 10px;
      gap: 4px 12px;
    }
    .item-row {
      padding: 10px 14px;
      gap: 5px;
    }
    .item-title {
      font-size: 13px;
    }
    :global([data-association-page] .status-message) {
      padding: 8px 14px;
    }
    :global([data-association-page] .dialog-head) {
      padding: 13px 16px 11px;
    }
    :global([data-association-page] .dialog-foot) {
      padding: 10px 14px;
    }
  }
}
</style>
