<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import type { CatalogChange } from "@atlas/shared/rules/catalog";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { emptyCatalog } from "@/domain/catalog/model.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { localId } from "@/domain/library/document.ts";
import {
  excludedSongs,
  reasonNames,
  reviewCounts,
  reviewQueue,
} from "@/domain/review/queue.ts";
import type { ReviewItem, ReviewTab } from "@/domain/review/queue.ts";
import { readCatalog, saveChanges } from "@/services/api/catalog-client.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  readReports,
  reportKinds,
  resolveReports,
} from "@/services/api/submissions-client.ts";
import type {
  OpenReport,
  ReportKind,
} from "@/services/api/submissions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";

const props = defineProps<{ initialTab?: ReviewTab }>();
const catalog = useCatalogStore(),
  notify = useNotice();
const snapshot = shallowRef<CatalogSnapshot>(emptyCatalog);
const reports = shallowRef<readonly OpenReport[]>([]);
const loading = ref(true),
  busy = ref(false),
  error = ref("");
const tab = ref<ReviewTab>(props.initialTab ?? "unreviewed");
const selected = ref(new Set<string>());
const limit = ref(100);
// 正在为哪条资源选歌 / 新建歌曲
const choosing = ref(""),
  query = ref(""),
  creating = ref(""),
  newTitle = ref(""),
  newArtist = ref("");
const searchInput = ref<HTMLInputElement[]>([]);
const titleInput = ref<HTMLInputElement[]>([]);

const tabs: { id: ReviewTab; label: string }[] = [
  { id: "pending", label: "待确认" },
  { id: "unreviewed", label: "待审核" },
  { id: "reported", label: "被报错" },
  { id: "rejected", label: "已排除" },
];
const counts = computed(() => reviewCounts(snapshot.value, reports.value));
const items = computed(() =>
  reviewQueue(snapshot.value, reports.value, tab.value),
);
const visible = computed(() => items.value.slice(0, limit.value));
// 待审核按规则预审分两组：需要看的在前，看起来没问题的在后，可以一起通过
const fine = computed(() =>
  tab.value === "unreviewed"
    ? items.value.filter((item) => !item.reasons.length)
    : [],
);
const needCount = computed(() => items.value.length - fine.value.length);
// 「已排除」分类里另外列出被排除的歌
const songsOut = computed(() =>
  tab.value === "rejected" ? excludedSongs(snapshot.value) : [],
);
const allChecked = computed(
  () =>
    visible.value.length > 0 &&
    visible.value.every((item) => selected.value.has(item.video.id)),
);
const someChecked = computed(
  () => selected.value.size > 0 && !allChecked.value,
);

const fold = (value: string) => value.normalize("NFKC").toLowerCase();
const matches = computed(() => {
  const terms = fold(query.value).trim().split(/\s+/u).filter(Boolean);
  if (!terms.length) return [];
  return snapshot.value.songs
    .filter((song) => song.review !== "rejected")
    .filter((song) => {
      const words = fold([song.title, ...song.aliases, song.artist].join(" "));
      return terms.every((term) => words.includes(term));
    })
    .slice(0, 8);
});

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

/** 立即执行一个操作，然后刷新审核页与曲库 */
async function act(operation: () => Promise<unknown>, done: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    await operation();
    notify(done);
    closeForms();
    await Promise.all([load(), catalog.reload()]);
  } catch (cause) {
    notify(errorMessage(cause), "error");
    await load();
  } finally {
    busy.value = false;
  }
}
const save = (changes: CatalogChange[], done: string) =>
  act(() => saveChanges(changes), done);

const update = (item: ReviewItem, data: Record<string, unknown>) =>
  ({
    type: "video.update",
    id: item.video.id,
    expected: item.video.updatedAt,
    data,
  }) as CatalogChange;

function restoreSong(song: CatalogSnapshot["songs"][number]) {
  void save(
    [
      {
        type: "song.update",
        id: song.id,
        expected: song.updatedAt,
        data: { review: "reviewed" },
      } as CatalogChange,
    ],
    "已撤销排除「" + song.title + "」",
  );
}

function review(
  list: readonly ReviewItem[],
  value: "reviewed" | "rejected" | "unreviewed",
) {
  if (!list.length) return;
  const label = {
    reviewed: "已通过",
    rejected: "已排除",
    unreviewed: "已撤销排除",
  }[value];
  void save(
    list.map((item) => update(item, { review: value })),
    label + " " + list.length + " 个资源",
  );
  clearSelection(list);
}
/** 报错的处理：已解决（改正了）或忽略（报错不成立），不改变审核状态 */
function resolve(
  list: readonly ReviewItem[],
  resolution: "resolved" | "ignored",
) {
  if (!list.length) return;
  void act(
    () =>
      resolveReports(
        list.map((item) => item.video.id),
        resolution,
      ),
    (resolution === "resolved" ? "已标为解决：" : "已忽略：") +
      list.length +
      " 个资源的报错",
  );
  clearSelection(list);
}
function clearSelection(list: readonly ReviewItem[]) {
  const next = new Set(selected.value);
  for (const item of list) next.delete(item.video.id);
  selected.value = next;
}
const picked = () =>
  items.value.filter((item) => selected.value.has(item.video.id));

function attach(item: ReviewItem, songId: string, title: string) {
  void save([update(item, { songId })], "已关联到「" + title + "」");
}
function detach(item: ReviewItem) {
  void save([update(item, { songId: null })], "已解除关联");
}
async function startCreate(item: ReviewItem) {
  closeForms();
  creating.value = item.video.id;
  newTitle.value = (item.video.partTitle || item.video.title).trim();
  newArtist.value = "";
  await nextTick();
  titleInput.value[0]?.focus();
}
function create(item: ReviewItem) {
  const title = newTitle.value.trim();
  if (!title) return;
  const id = localId("s");
  void save(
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
async function startChoose(item: ReviewItem) {
  closeForms();
  choosing.value = item.video.id;
  await nextTick();
  searchInput.value[0]?.focus();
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
// 人声标签：三选一，替换资源上原有的人声标签
const vocalTags = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];
const vocalNames: Record<string, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  "vocal-unmarked": "未标注 Vocal",
};
const vocalOf = (item: ReviewItem) =>
  ["on", "off"].find((tag) => item.video.tagIds.includes(tag)) ??
  "vocal-unmarked";
function setVocal(item: ReviewItem, id: string) {
  if (id === vocalOf(item)) return;
  void save(
    [
      update(item, {
        tagIds: [
          ...item.video.tagIds.filter((tag) => !vocalTags.includes(tag)),
          id,
        ],
      }),
    ],
    "已改为 " + vocalNames[id],
  );
}
const emptyText = {
  pending: "没有待确认的资源",
  unreviewed: "没有待审核的资源",
  reported: "没有未处理的报错",
  rejected: "没有被排除的歌曲或资源",
};
</script>

<template>
  <section class="review-page" data-review-page>
    <div class="review-panel">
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
            {{ item.label
            }}<span
              class="tab-count"
              :data-alert="
                item.id === 'reported' && counts.reported ? '' : undefined
              "
              >{{ counts[item.id] }}</span
            >
          </button>
        </nav>
        <div v-if="visible.length" class="review-batch">
          <label class="check-all"
            ><input
              type="checkbox"
              :checked="allChecked"
              :indeterminate="someChecked"
              @change="toggleAll(($event.target as HTMLInputElement).checked)"
            />全选</label
          >
          <template v-if="selected.size">
            <span class="picked">已选 {{ selected.size }} 项</span>
            <template v-if="tab === 'unreviewed' || tab === 'pending'">
              <button
                type="button"
                class="good"
                data-batch-approve
                :disabled="busy"
                @click="review(picked(), 'reviewed')"
              >
                <AtlasIcon name="check" />批量通过
              </button>
              <button
                type="button"
                data-batch-reject
                :disabled="busy"
                @click="review(picked(), 'rejected')"
              >
                批量排除
              </button>
            </template>
            <template v-else-if="tab === 'reported'">
              <button
                type="button"
                class="good"
                data-batch-resolve
                :disabled="busy"
                @click="resolve(picked(), 'resolved')"
              >
                <AtlasIcon name="check" />批量标为已解决
              </button>
              <button
                type="button"
                data-batch-ignore
                :disabled="busy"
                @click="resolve(picked(), 'ignored')"
              >
                批量忽略
              </button>
            </template>
            <button
              v-else
              type="button"
              data-batch-restore
              :disabled="busy"
              @click="review(picked(), 'unreviewed')"
            >
              批量撤销排除
            </button>
          </template>
        </div>
      </header>

      <p v-if="tab === 'pending'" class="tab-hint">
        收录时判断不太像卡拉 OK 的资源，确认前不在曲库中显示。是卡拉 OK
        就通过（可以先改关联和人声），不是就排除，以后也不会再收录。
      </p>
      <p v-else-if="tab === 'unreviewed' && items.length" class="tab-hint">
        未审核的资源已经能搜到。需要看的排在前面并写明原因；后面看起来没问题的，扫一眼就可以一起通过。
      </p>
      <p v-else-if="tab === 'reported'" class="tab-hint">
        先在下方改正（例如更换关联歌曲），再标为已解决；报错不成立就忽略。处理报错不影响资源的审核状态。
      </p>
      <p v-else-if="tab === 'rejected'" class="tab-hint">
        被排除的歌曲和资源不在曲库中显示，再次提交或导入也不会重新收录。资源撤销排除后回到待审核，歌曲撤销排除后直接恢复。
      </p>
      <StatusMessage :text="error" tone="error" />
      <p v-if="loading" class="empty">正在载入…</p>
      <p v-else-if="!items.length && !songsOut.length" class="empty">
        {{ emptyText[tab] }}
      </p>
      <template v-if="!loading && songsOut.length">
        <h3 class="list-label">歌曲 {{ songsOut.length }}</h3>
        <ul class="review-list">
          <li
            v-for="song in songsOut"
            :key="song.id"
            class="review-item"
            :data-excluded-song="song.id"
          >
            <div class="item-main">
              <strong class="excluded-title">{{ song.title }}</strong>
              <span class="excluded-artist">{{
                song.artist || "未填写演唱者"
              }}</span>
            </div>
            <div class="item-actions">
              <button
                type="button"
                :data-restore-song="song.id"
                :disabled="busy"
                @click="restoreSong(song)"
              >
                撤销排除
              </button>
            </div>
          </li>
        </ul>
        <h3 v-if="items.length" class="list-label">资源 {{ items.length }}</h3>
      </template>

      <ul v-else class="review-list">
        <template v-for="(item, index) in visible" :key="item.video.id">
          <li
            v-if="tab === 'unreviewed' && index === 0 && needCount"
            class="group-head"
            data-review-group="need"
          >
            需要看 {{ needCount }}
          </li>
          <li
            v-if="tab === 'unreviewed' && index === needCount"
            class="group-head"
            data-review-group="fine"
          >
            看起来没问题 {{ fine.length }}
            <button
              type="button"
              class="good"
              data-approve-fine
              :disabled="busy"
              @click="review(fine, 'reviewed')"
            >
              <AtlasIcon name="check" />全部通过
            </button>
          </li>
          <li
            class="review-item"
            :class="{ selected: selected.has(item.video.id) }"
            :data-review-item="item.video.id"
          >
            <input
              type="checkbox"
              class="item-check"
              :aria-label="'选择 ' + item.video.title"
              :checked="selected.has(item.video.id)"
              @change="
                toggle(
                  item.video.id,
                  ($event.target as HTMLInputElement).checked,
                )
              "
            />
            <div class="item-main">
              <a
                class="item-title"
                :href="videoLink(item)"
                target="_blank"
                rel="noreferrer"
                :title="item.video.title"
                ><span
                  >{{ item.video.title
                  }}<template v-if="item.video.partTitle">
                    · {{ item.video.partTitle }}</template
                  ></span
                ><AtlasIcon name="external"
              /></a>
              <div class="item-meta">
                <span v-if="item.video.durationSec !== null">{{
                  duration(item.video.durationSec)
                }}</span>
                <span v-if="item.video.uploaderName"
                  >UP 主：{{ item.video.uploaderName }}</span
                >
                <span class="bvid"
                  >{{ item.video.bvid
                  }}<template v-if="item.video.page > 1">
                    P{{ item.video.page }}</template
                  ></span
                >
                <select
                  class="vocal-select"
                  aria-label="人声"
                  :data-vocal="vocalOf(item)"
                  :data-vocal-video="item.video.id"
                  :value="vocalOf(item)"
                  :disabled="busy"
                  @change="
                    setVocal(item, ($event.target as HTMLSelectElement).value)
                  "
                >
                  <option
                    v-for="(name, id) in vocalNames"
                    :key="id"
                    :value="id"
                  >
                    {{ name }}
                  </option>
                </select>
                <span
                  v-if="
                    tab === 'reported' && item.video.review === 'unreviewed'
                  "
                  class="state"
                  >未审核，处理报错后回到待审核</span
                >
                <span
                  v-if="
                    !item.video.available &&
                    !item.reasons.includes('unavailable')
                  "
                  class="dead"
                  >链接已失效</span
                >
              </div>
              <div v-if="item.reasons.length" class="reasons">
                <span
                  v-for="reason in item.reasons"
                  :key="reason"
                  class="reason"
                  :data-reason="reason"
                  >{{ reasonNames[reason] }}</span
                >
              </div>

              <div
                v-for="report in item.reports"
                :key="report.id"
                class="report-bar"
              >
                <AtlasIcon name="flag" /><span
                  ><b>{{
                    reportKinds[report.kind as ReportKind] ?? report.kind
                  }}</b
                  >{{ report.note ? "：" + report.note : "" }}</span
                >
              </div>

              <!-- 选择歌曲：搜索卡片接管关联槽 -->
              <div
                v-if="choosing === item.video.id"
                class="slot search-card"
                data-choose-song
              >
                <div class="search-head">
                  <AtlasIcon name="search" />
                  <input
                    ref="searchInput"
                    v-model="query"
                    type="text"
                    placeholder="输入歌名、别名或演唱者"
                    aria-label="搜索歌曲"
                    @keydown.esc="closeForms"
                  />
                  <button
                    v-if="query"
                    type="button"
                    class="clear"
                    aria-label="清空"
                    @click="query = ''"
                  >
                    <AtlasIcon name="close" />
                  </button>
                  <button type="button" class="ghost" @click="closeForms">
                    取消
                  </button>
                </div>
                <ul v-if="matches.length" class="search-results">
                  <li v-for="song in matches" :key="song.id">
                    <button
                      type="button"
                      :disabled="busy || song.id === item.song?.id"
                      @click="attach(item, song.id, song.title)"
                    >
                      <span class="song-name">
                        <b>{{ song.title }}</b>
                        <small v-if="song.artist">{{ song.artist }}</small>
                      </span>
                      <span class="link-text">{{
                        song.id === item.song?.id ? "当前" : "关联"
                      }}</span>
                    </button>
                  </li>
                </ul>
                <div class="search-foot">
                  <span>{{
                    query.trim()
                      ? matches.length
                        ? "找到 " + matches.length + " 首歌曲"
                        : "没有找到"
                      : "输入关键词搜索曲库"
                  }}</span>
                  <button
                    type="button"
                    class="ghost accent"
                    @click="startCreate(item)"
                  >
                    <AtlasIcon name="plus" />没有合适的？新建歌曲
                  </button>
                </div>
              </div>

              <!-- 新建歌曲 -->
              <form
                v-else-if="creating === item.video.id"
                class="slot create-card"
                @submit.prevent="create(item)"
              >
                <div class="create-head">新建歌曲并关联</div>
                <div class="create-fields">
                  <label
                    >歌名<input
                      ref="titleInput"
                      v-model="newTitle"
                      required
                      name="songTitle"
                      @keydown.esc="closeForms"
                  /></label>
                  <label
                    >演唱者（多位以「、」分隔）<input
                      v-model="newArtist"
                      name="songArtist"
                      @keydown.esc="closeForms"
                  /></label>
                </div>
                <div class="create-foot">
                  <button type="button" @click="closeForms">取消</button>
                  <button
                    type="submit"
                    class="primary-button"
                    :disabled="busy || !newTitle.trim()"
                  >
                    新建并关联
                  </button>
                </div>
              </form>

              <!-- 已关联 -->
              <div v-else-if="item.song" class="slot linked">
                <AtlasIcon name="music" />
                <span class="song-name inline">
                  <b>{{ item.song.title }}</b>
                  <small v-if="item.song.artist">{{ item.song.artist }}</small>
                </span>
                <button
                  type="button"
                  class="ghost"
                  :disabled="busy"
                  @click="startChoose(item)"
                >
                  更换
                </button>
                <button
                  type="button"
                  class="ghost"
                  :disabled="busy"
                  @click="detach(item)"
                >
                  解除
                </button>
              </div>

              <!-- 未关联 -->
              <div v-else class="slot unlinked">
                <div class="unlinked-head">
                  <span class="muted"
                    ><AtlasIcon name="unlinked" />未关联歌曲</span
                  >
                  <button
                    type="button"
                    class="small"
                    :disabled="busy"
                    @click="startChoose(item)"
                  >
                    <AtlasIcon name="search" />选择歌曲
                  </button>
                  <button
                    type="button"
                    class="small"
                    data-create-song
                    :disabled="busy"
                    @click="startCreate(item)"
                  >
                    <AtlasIcon name="plus" />新建歌曲
                  </button>
                </div>
                <div
                  v-for="song in item.candidates"
                  :key="song.id"
                  class="candidate"
                >
                  <span class="candidate-tag">同名候选</span>
                  <span class="song-name inline">
                    <b>{{ song.title }}</b>
                    <small v-if="song.artist">{{ song.artist }}</small>
                  </span>
                  <button
                    type="button"
                    class="attach"
                    :data-attach-to="song.id"
                    :disabled="busy"
                    @click="attach(item, song.id, song.title)"
                  >
                    关联
                  </button>
                </div>
              </div>
            </div>

            <div class="item-actions">
              <template v-if="tab === 'unreviewed' || tab === 'pending'">
                <button
                  type="button"
                  class="good"
                  :data-approve-video="item.video.id"
                  :disabled="busy"
                  @click="review([item], 'reviewed')"
                >
                  <AtlasIcon name="check" />通过
                </button>
                <button
                  type="button"
                  class="neutral-danger"
                  :data-reject-video="item.video.id"
                  :disabled="busy"
                  @click="review([item], 'rejected')"
                >
                  排除
                </button>
              </template>
              <template v-else-if="tab === 'reported'">
                <button
                  type="button"
                  class="good"
                  :data-resolve-video="item.video.id"
                  :disabled="busy"
                  title="已经改正，关闭报错"
                  @click="resolve([item], 'resolved')"
                >
                  <AtlasIcon name="check" />已解决
                </button>
                <button
                  type="button"
                  :data-ignore-video="item.video.id"
                  :disabled="busy"
                  title="报错不成立，关闭报错"
                  @click="resolve([item], 'ignored')"
                >
                  忽略
                </button>
              </template>
              <button
                v-else
                type="button"
                :data-restore-video="item.video.id"
                :disabled="busy"
                @click="review([item], 'unreviewed')"
              >
                撤销排除
              </button>
            </div>
          </li>
        </template>
      </ul>
      <button
        v-if="items.length > limit"
        type="button"
        class="ghost more"
        @click="limit += 100"
      >
        显示更多（还有 {{ items.length - limit }} 个）
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 克制：用中性灰底分层次；主题色只用于文字、图标和当前页签，不用主题色调出的浅色底 */
@layer components {
  .review-page {
    max-inline-size: 980px;
    margin-inline: auto;
    padding: 16px var(--gutter, 16px) 32px;
  }
  .review-panel {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }

  .review-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding-inline: 20px;
    border-block-end: 1px solid var(--line);
  }
  .review-tabs {
    display: flex;
    gap: 22px;
  }
  .review-tabs button {
    position: relative;
    min-block-size: 52px;
    padding: 0 2px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--secondary);
  }
  .review-tabs button[aria-current="page"] {
    color: var(--ink);
    font-weight: 600;
  }
  .review-tabs button[aria-current="page"]::after {
    content: "";
    position: absolute;
    inset: auto 0 -1px;
    block-size: 2px;
    background: var(--accent);
  }
  .tab-count {
    margin-inline-start: 6px;
    color: var(--muted);
    font-size: var(--text-small);
    font-weight: 400;
  }
  .tab-count[data-alert] {
    color: var(--danger);
    font-weight: 600;
  }
  .review-batch {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    padding-block: 8px;
  }
  .check-all {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .picked {
    padding-inline-start: 10px;
    border-inline-start: 1px solid var(--line);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .tab-hint {
    margin: 0;
    padding: 10px 20px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty {
    margin: 0;
    padding: 48px 0;
    text-align: center;
    color: var(--muted);
  }

  .review-page button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  button :deep(svg) {
    inline-size: 15px;
    block-size: 15px;
    flex: none;
  }
  .good :deep(svg) {
    color: var(--success);
  }
  .neutral-danger:hover:not(:disabled) {
    color: var(--danger);
  }
  .ghost {
    min-block-size: 30px;
    padding: 0 8px;
    border-color: transparent;
    background: transparent;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .ghost:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .ghost.accent {
    color: var(--accent);
  }
  .small {
    min-block-size: 30px;
    padding: 0 10px;
    font-size: var(--text-small);
  }

  .review-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .review-item {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 16px 20px;
  }
  .review-item + .review-item {
    border-block-start: 1px solid var(--line);
  }
  .review-item.selected {
    background: var(--subtle);
  }
  .item-check {
    margin-block-start: 5px;
  }
  .item-main {
    display: grid;
    flex: 1;
    min-inline-size: 0;
    gap: 8px;
  }
  .item-title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-inline-size: 0;
    color: var(--ink);
    font-weight: 600;
    text-decoration: none;
  }
  .item-title > span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .item-title :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    flex: none;
    color: var(--muted);
  }
  .item-title:hover,
  .item-title:hover :deep(svg) {
    color: var(--accent);
  }
  .item-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 0;
    margin-block-start: -4px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .item-meta > span + span::before {
    content: "·";
    margin-inline: 8px;
  }
  .item-meta > .state::before,
  .item-meta > .dead::before {
    content: none;
  }
  .item-meta > .state,
  .item-meta > .dead {
    margin-inline-start: 10px;
  }
  .bvid {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .vocal-select {
    flex: none;
    inline-size: auto;
    min-block-size: 0;
    margin-inline-start: 10px;
    padding: 0 18px 0 6px;
    border-color: var(--line);
    background-color: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .vocal-select[data-vocal="on"] {
    color: var(--vocal-on);
  }
  .vocal-select[data-vocal="off"] {
    color: var(--vocal-off);
  }
  .dead {
    color: var(--danger);
  }
  .report-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--danger);
    font-size: var(--text-small);
  }
  .report-bar b {
    font-weight: 600;
  }
  .report-bar :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    flex: none;
  }

  /* 关联槽：浅灰底细边框，已关联用左侧强调色细线 */
  .slot {
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--subtle);
    font-size: var(--text-small);
  }
  .song-name {
    display: grid;
    min-inline-size: 0;
  }
  .song-name.inline {
    display: flex;
    flex: 1;
    align-items: baseline;
    gap: 8px;
  }
  .song-name b {
    flex: none;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .song-name small {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .linked {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 12px;
    border-inline-start: 2px solid var(--accent);
  }
  .linked > :deep(svg) {
    inline-size: 15px;
    block-size: 15px;
    flex: none;
    color: var(--accent);
  }
  .unlinked {
    border-style: dashed;
  }
  .unlinked-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 12px;
  }
  .unlinked-head .muted {
    display: inline-flex;
    flex: 1;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }
  .unlinked-head .muted :deep(svg) {
    inline-size: 15px;
    block-size: 15px;
  }
  .candidate {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px 6px 12px;
    border-block-start: 1px solid var(--line);
  }
  .candidate-tag {
    flex: none;
    padding: 1px 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.75rem;
  }
  .attach {
    flex: none;
    min-block-size: 28px;
    padding: 0 12px;
    font-size: var(--text-small);
  }

  .search-card,
  .create-card {
    overflow: hidden;
    background: var(--surface);
  }
  .search-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 6px 4px 12px;
    border-block-end: 1px solid var(--line);
  }
  .search-head > :deep(svg) {
    inline-size: 15px;
    block-size: 15px;
    flex: none;
    color: var(--muted);
  }
  .search-head input {
    flex: 1;
    min-inline-size: 0;
    min-block-size: 34px;
    padding: 0;
    border: 0;
    outline: 0;
    background: transparent;
    font-size: var(--text-body);
  }
  .clear {
    min-block-size: 26px;
    inline-size: 26px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
  }
  .clear:hover {
    background: var(--hover);
  }
  .clear :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
  }
  .search-results {
    list-style: none;
    margin: 0;
    padding: 4px;
    max-block-size: 16rem;
    overflow: auto;
  }
  .search-results button {
    justify-content: space-between;
    inline-size: 100%;
    min-block-size: 0;
    padding: 8px 10px;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
    text-align: start;
  }
  .search-results button:hover:not(:disabled) {
    background: var(--hover);
  }
  .link-text {
    flex: none;
    color: var(--accent);
  }
  .search-results button:disabled .link-text {
    color: var(--muted);
  }
  .search-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 6px 4px 12px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
  }

  .create-head {
    padding: 8px 12px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
    color: var(--ink);
    font-weight: 600;
  }
  .create-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 12px;
    padding: 12px;
  }
  .create-fields label {
    display: grid;
    gap: 6px;
    color: var(--secondary);
  }
  .create-foot {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 8px 12px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }

  .item-actions {
    display: flex;
    flex: none;
    gap: 8px;
  }
  .group-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 20px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
    font-size: var(--text-small);
    font-weight: 500;
  }
  .reasons {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .reason {
    padding: 1px 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.75rem;
  }
  .list-label {
    margin: 0;
    padding: 10px 20px 6px;
    border-block-start: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--text-small);
    font-weight: 500;
  }
  .excluded-title {
    color: var(--ink);
    font-weight: 600;
  }
  .excluded-artist {
    margin-block-start: -6px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .item-actions button {
    min-inline-size: 64px;
  }
  .more {
    display: flex;
    margin: 8px auto 12px;
  }

  @media (max-width: 720px) {
    .review-head,
    .review-item {
      padding-inline: 14px;
    }
    .tab-hint {
      padding-inline: 14px;
    }
    .review-item {
      flex-wrap: wrap;
    }
    .item-main {
      flex-basis: calc(100% - 30px);
    }
    .item-actions {
      inline-size: 100%;
      justify-content: flex-end;
    }
    .create-fields {
      grid-template-columns: minmax(0, 1fr);
    }
    .song-name.inline {
      flex-wrap: wrap;
      row-gap: 0;
    }
  }
}
</style>
