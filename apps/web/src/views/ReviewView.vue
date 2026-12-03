<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import type { CatalogChange } from "@atlas/shared/rules/catalog";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { emptyCatalog } from "@/domain/catalog/model.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { localId } from "@/domain/library/document.ts";
import { searchMoveTargets } from "@/domain/library/move-resource.ts";
import { reviewCounts, reviewQueue } from "@/domain/review/queue.ts";
import type { ReviewItem, ReviewTab } from "@/domain/review/queue.ts";
import { readCatalog, saveChanges } from "@/services/api/catalog-client.ts";
import { errorMessage } from "@/services/api/http.ts";
import { readReports, reportKinds } from "@/services/api/submissions-client.ts";
import type {
  OpenReport,
  ReportKind,
} from "@/services/api/submissions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";

const catalog = useCatalogStore(),
  notify = useNotice();
const snapshot = shallowRef<CatalogSnapshot>(emptyCatalog);
const reports = shallowRef<readonly OpenReport[]>([]);
const loading = ref(true),
  busy = ref(false),
  error = ref("");
const tab = ref<ReviewTab>("unreviewed");
const selected = ref(new Set<string>());
const limit = ref(100);
// 正在为哪条资源选歌 / 新建歌曲
const choosing = ref(""),
  query = ref(""),
  creating = ref(""),
  newTitle = ref(""),
  newArtist = ref("");

const tabs: { id: ReviewTab; label: string }[] = [
  { id: "unreviewed", label: "待审核" },
  { id: "reported", label: "被报错" },
  { id: "rejected", label: "已拒绝" },
];
const counts = computed(() => reviewCounts(snapshot.value, reports.value));
const items = computed(() =>
  reviewQueue(snapshot.value, reports.value, tab.value),
);
const visible = computed(() => items.value.slice(0, limit.value));
const allChecked = computed(
  () =>
    visible.value.length > 0 &&
    visible.value.every((item) => selected.value.has(item.video.id)),
);
const matches = computed(() =>
  query.value.trim()
    ? searchMoveTargets(snapshot.value, null, query.value).slice(0, 8)
    : [],
);

watch(tab, () => {
  selected.value = new Set();
  limit.value = 100;
  closeForms();
});

async function load() {
  try {
    const [library, open] = await Promise.all([
      readCatalog(true),
      readReports(),
    ]);
    snapshot.value = library;
    reports.value = open;
    error.value = "";
    const ids = new Set(library.videos.map((video) => video.id));
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)));
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

/** 立即保存一批修改，然后刷新审核页与曲库 */
async function run(changes: CatalogChange[], done: string) {
  if (!changes.length || busy.value) return;
  busy.value = true;
  try {
    await saveChanges(changes);
    notify(done);
    closeForms();
    await Promise.all([load(), catalog.reload()]);
  } catch (cause) {
    notify(errorMessage(cause));
    await load();
  } finally {
    busy.value = false;
  }
}

const update = (item: ReviewItem, data: Record<string, unknown>) =>
  ({
    type: "video.update",
    id: item.video.id,
    expected: item.video.updatedAt,
    data,
  }) as CatalogChange;

function review(
  list: readonly ReviewItem[],
  value: "reviewed" | "rejected" | "unreviewed",
) {
  const label = {
    reviewed: "已通过",
    rejected: "已拒绝",
    unreviewed: "已撤销拒绝",
  }[value];
  void run(
    list.map((item) => update(item, { review: value })),
    label + " " + list.length + " 个资源",
  );
  for (const item of list) selected.value.delete(item.video.id);
}
const picked = () =>
  items.value.filter((item) => selected.value.has(item.video.id));

function attach(item: ReviewItem, songId: string, title: string) {
  void run([update(item, { songId })], "已关联到「" + title + "」");
}
function detach(item: ReviewItem) {
  void run([update(item, { songId: null })], "已解除关联");
}
function startCreate(item: ReviewItem) {
  closeForms();
  creating.value = item.video.id;
  newTitle.value = (item.video.partTitle || item.video.title).trim();
  newArtist.value = "";
}
function create(item: ReviewItem) {
  const title = newTitle.value.trim();
  if (!title) return;
  const id = localId("s");
  void run(
    [
      {
        type: "song.create",
        id,
        data: { title, artist: newArtist.value.trim() },
      },
      update(item, { songId: id }),
    ],
    "已新建歌曲「" + title + "」并关联",
  );
}
function startChoose(item: ReviewItem) {
  closeForms();
  choosing.value = item.video.id;
}
function closeForms() {
  choosing.value = creating.value = query.value = "";
}
function toggle(id: string, checked: boolean) {
  const next = new Set(selected.value);
  if (checked) next.add(id);
  else next.delete(id);
  selected.value = next;
}
function toggleAll(checked: boolean) {
  selected.value = new Set(
    checked ? visible.value.map((item) => item.video.id) : [],
  );
}

const videoLink = (item: ReviewItem) =>
  "https://www.bilibili.com/video/" +
  item.video.bvid +
  "/" +
  (item.video.page > 1 ? "?p=" + item.video.page : "");
const duration = (seconds: number | null) =>
  seconds === null
    ? ""
    : Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
const meta = (item: ReviewItem) =>
  [
    duration(item.video.durationSec),
    item.video.uploaderName ? "UP 主：" + item.video.uploaderName : "",
    item.video.bvid + (item.video.page > 1 ? " P" + item.video.page : ""),
  ]
    .filter(Boolean)
    .join(" · ");
const tagNames = (item: ReviewItem) =>
  item.video.tagIds
    .map((id) => snapshot.value.tags.find((tag) => tag.id === id)?.name)
    .filter(Boolean)
    .join("、");
</script>

<template>
  <section class="atlas-frame review-page" data-review-page>
    <header class="review-head">
      <nav class="review-tabs" aria-label="审核分类">
        <button
          v-for="item in tabs"
          :key="item.id"
          type="button"
          :aria-current="tab === item.id ? 'page' : undefined"
          :data-review-tab="item.id"
          @click="tab = item.id"
        >
          {{ item.label }}<span class="count">{{ counts[item.id] }}</span>
        </button>
      </nav>
      <div v-if="visible.length" class="review-batch">
        <label class="check-all"
          ><input
            type="checkbox"
            :checked="allChecked"
            @change="toggleAll(($event.target as HTMLInputElement).checked)"
          />全选</label
        >
        <span class="hint">已选 {{ selected.size }} 个</span>
        <template v-if="tab === 'rejected'">
          <button
            type="button"
            data-batch-restore
            :disabled="busy || !selected.size"
            @click="review(picked(), 'unreviewed')"
          >
            撤销拒绝
          </button>
        </template>
        <template v-else>
          <button
            type="button"
            data-batch-approve
            :disabled="busy || !selected.size"
            @click="review(picked(), 'reviewed')"
          >
            通过
          </button>
          <button
            type="button"
            data-batch-reject
            :disabled="busy || !selected.size"
            @click="review(picked(), 'rejected')"
          >
            拒绝
          </button>
        </template>
      </div>
    </header>

    <p v-if="tab === 'rejected'" class="hint">
      被拒绝的资源不在曲库中显示，再次提交也不会重新收录。撤销拒绝后回到待审核。
    </p>
    <StatusMessage :text="error" tone="error" />
    <p v-if="loading" class="empty">正在载入…</p>
    <p v-else-if="!items.length" class="empty">
      {{
        {
          unreviewed: "没有待审核的资源",
          reported: "没有未处理的报错",
          rejected: "没有被拒绝的资源",
        }[tab]
      }}
    </p>

    <ul v-else class="review-list">
      <li
        v-for="item in visible"
        :key="item.video.id"
        class="review-item"
        :data-review-item="item.video.id"
      >
        <input
          type="checkbox"
          :aria-label="'选择 ' + item.video.title"
          :checked="selected.has(item.video.id)"
          @change="
            toggle(item.video.id, ($event.target as HTMLInputElement).checked)
          "
        />
        <div class="item-main">
          <a
            class="item-title"
            :href="videoLink(item)"
            target="_blank"
            rel="noreferrer"
            :title="item.video.title"
            >{{ item.video.title
            }}<template v-if="item.video.partTitle">
              · {{ item.video.partTitle }}</template
            ></a
          >
          <span class="item-meta"
            >{{ meta(item)
            }}<template v-if="tagNames(item)"> · {{ tagNames(item) }}</template
            ><template v-if="!item.video.available">
              · 链接已失效</template
            ></span
          >

          <ul v-if="item.reports.length" class="reports">
            <li v-for="report in item.reports" :key="report.id">
              <AtlasIcon name="flag" />{{
                reportKinds[report.kind as ReportKind] ?? report.kind
              }}<template v-if="report.note">：{{ report.note }}</template>
            </li>
          </ul>

          <div class="song-line">
            <template v-if="item.song">
              <span
                >关联到「{{ item.song.title
                }}<template v-if="item.song.artist">
                  · {{ item.song.artist }}</template
                >」</span
              >
              <button
                type="button"
                class="text-button"
                :disabled="busy"
                @click="startChoose(item)"
              >
                更改
              </button>
              <button
                type="button"
                class="text-button"
                :disabled="busy"
                @click="detach(item)"
              >
                解除关联
              </button>
            </template>
            <template v-else>
              <span class="muted">未关联歌曲</span>
              <button
                v-for="song in item.candidates"
                :key="song.id"
                type="button"
                class="chip"
                :data-attach-to="song.id"
                :disabled="busy"
                @click="attach(item, song.id, song.title)"
              >
                关联「{{ song.title
                }}<template v-if="song.artist"> · {{ song.artist }}</template
                >」
              </button>
              <button
                type="button"
                class="text-button"
                :disabled="busy"
                @click="startChoose(item)"
              >
                选择歌曲
              </button>
              <button
                type="button"
                class="text-button"
                data-create-song
                :disabled="busy"
                @click="startCreate(item)"
              >
                新建为歌曲
              </button>
            </template>
          </div>

          <div v-if="choosing === item.video.id" class="inline-form">
            <input
              v-model="query"
              type="search"
              placeholder="输入歌名、别名或演唱者"
              aria-label="搜索歌曲"
              autofocus
              @keydown.esc="closeForms"
            />
            <div class="matches">
              <button
                v-for="match in matches"
                :key="match.id"
                type="button"
                class="chip"
                :disabled="busy || match.id === item.song?.id"
                @click="attach(item, match.id, match.label)"
              >
                {{ match.label }}
              </button>
              <span v-if="query.trim() && !matches.length" class="muted"
                >没有找到</span
              >
              <button type="button" class="text-button" @click="closeForms">
                取消
              </button>
            </div>
          </div>

          <form
            v-if="creating === item.video.id"
            class="inline-form"
            @submit.prevent="create(item)"
          >
            <input
              v-model="newTitle"
              required
              aria-label="歌名"
              placeholder="歌名"
              name="songTitle"
            />
            <input
              v-model="newArtist"
              aria-label="演唱者"
              placeholder="演唱者，多位以「、」分隔"
              name="songArtist"
            />
            <div class="matches">
              <button type="submit" :disabled="busy || !newTitle.trim()">
                新建并关联
              </button>
              <button type="button" class="text-button" @click="closeForms">
                取消
              </button>
            </div>
          </form>
        </div>

        <div class="item-actions">
          <template v-if="tab === 'rejected'">
            <button
              type="button"
              :data-restore-video="item.video.id"
              :disabled="busy"
              @click="review([item], 'unreviewed')"
            >
              撤销拒绝
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="primary-button"
              :data-approve-video="item.video.id"
              :disabled="busy"
              @click="review([item], 'reviewed')"
            >
              通过
            </button>
            <button
              type="button"
              :data-reject-video="item.video.id"
              :disabled="busy"
              @click="review([item], 'rejected')"
            >
              拒绝
            </button>
          </template>
        </div>
      </li>
    </ul>
    <button
      v-if="items.length > limit"
      type="button"
      class="text-button more"
      @click="limit += 100"
    >
      显示更多（还有 {{ items.length - limit }} 个）
    </button>
  </section>
</template>

<style scoped>
@layer components {
  .review-page {
    display: grid;
    gap: 12px;
    padding-block: 16px 32px;
  }
  .review-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .review-tabs {
    display: flex;
    gap: 4px;
  }
  .review-tabs button {
    border-color: transparent;
    background: transparent;
  }
  .review-tabs button[aria-current="page"] {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .count {
    margin-inline-start: 6px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .review-batch {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .check-all {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-small);
  }
  .hint,
  .muted {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty {
    padding: 32px 0;
    text-align: center;
    color: var(--muted);
  }
  .review-list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .review-item {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 14px;
  }
  .review-item + .review-item {
    border-block-start: 1px solid var(--line);
  }
  .review-item > input {
    margin-block-start: 4px;
  }
  .item-main {
    display: grid;
    flex: 1;
    min-inline-size: 0;
    gap: 4px;
  }
  .item-title {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--ink);
    font-weight: 600;
    text-decoration: none;
  }
  .item-title:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .item-meta {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .reports {
    list-style: none;
    margin: 0;
    padding: 0;
    color: var(--danger);
    font-size: var(--text-small);
  }
  .reports li {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .song-line,
  .matches {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: var(--text-small);
  }
  .song-line .text-button,
  .matches .text-button {
    min-block-size: 0;
    padding: 0;
  }
  .chip {
    min-block-size: 28px;
    padding: 2px 10px;
    border-radius: 999px;
    font-size: var(--text-small);
  }
  .inline-form {
    display: grid;
    gap: 6px;
    max-inline-size: 36rem;
    padding: 8px 10px;
    border-radius: var(--control-radius);
    background: var(--subtle);
  }
  .item-actions {
    display: flex;
    flex: none;
    gap: 6px;
  }
  .more {
    justify-self: center;
  }
  @media (max-width: 640px) {
    .review-item {
      flex-wrap: wrap;
    }
    .item-actions {
      inline-size: 100%;
      justify-content: flex-end;
    }
  }
}
</style>
