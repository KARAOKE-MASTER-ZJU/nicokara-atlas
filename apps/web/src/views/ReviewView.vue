<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  ref,
  shallowRef,
  shallowReactive,
  watch,
} from "vue";
import type {
  CatalogChange,
  CatalogChangeResult,
  Vocal,
} from "@atlas/shared/rules/catalog";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import TagInput from "@/components/ui/TagInput.vue";
import { useNotice } from "@/composables/notice.ts";
import { formatArtists } from "@/domain/catalog/credits.ts";
import { emptyCatalog } from "@/domain/catalog/model.ts";
import { distinctPartTitle } from "@/domain/catalog/resources.ts";
import {
  uploaderName,
  uploaderNames,
  withUrl,
} from "@/domain/catalog/snapshot.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { normalizeTagList } from "@/domain/library/tag-list.ts";
import { localId } from "@/domain/library/document.ts";
import {
  candidateLookup,
  reviewSnapshot,
  reviewTabActions,
  reviewTabs,
  reasonNames,
  reviewCounts,
  reviewQueue,
} from "@/domain/review/queue.ts";
import type {
  ReviewItem,
  ReviewReason,
  ReviewTab,
} from "@/domain/review/queue.ts";
import { NORMAL_DURATION } from "@atlas/shared/rules/karaoke";
import { saveChanges } from "@/services/api/catalog-client.ts";
import {
  readReviewQueue,
  readExcluded,
  type ExcludedKind,
} from "@/services/api/review-client.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  reportKinds,
  resolveReports,
} from "@/services/api/submissions-client.ts";
import type {
  OpenReport,
  ReportKind,
} from "@/services/api/submissions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useReviewBadge } from "@/features/review/review-badge.ts";

const tab = defineModel<ReviewTab>("tab", { required: true });
const catalog = useCatalogStore(),
  reviewBadge = useReviewBadge(),
  notify = useNotice();
// 队列接口返回的数据（待入库、被报错），以及本页保存后的记录和已排除分页
const snapshot = shallowRef<CatalogSnapshot>(emptyCatalog);
const queueVersion = ref("0");
// 队列首次载入完成之前只显示骨架
const loaded = ref(false);
// 本页保存过的记录 ID → 保存回执的版本；公开曲库同步到这个版本之前以本页的记录为准
const written = shallowRef<ReadonlyMap<string, string>>(new Map());
// 队列载入后加上本地公开曲库里的待审核资源
const combined = computed(() =>
  reviewSnapshot(
    loaded.value,
    snapshot.value,
    queueVersion.value,
    written.value,
    catalog.saved,
  ),
);
const uploaders = computed(() => uploaderNames(combined.value));
const reports = shallowRef<readonly OpenReport[]>([]);
const loading = ref(true),
  processing = ref(new Set<string>()),
  error = ref("");
const selected = ref(new Set<string>());
const expandedGroups = ref(new Set<string>());
const limit = ref(100);
// 正在为哪条资源选歌 / 新建歌曲
const choosing = ref(""),
  query = ref(""),
  creating = ref(""),
  newTitle = ref(""),
  newArtists = ref<string[]>([]);
const searchInput = ref<HTMLInputElement[]>([]);
const titleInput = ref<HTMLInputElement[]>([]);
const createArtistsInput = ref<InstanceType<typeof TagInput>[]>([]);

// 排除、忽略、撤销排除、处理报错要受信任账号；普通账号在审核页能通过、转待审核和改关联、人声
const account = useAccountStore();
const actions = computed(() => reviewTabActions(tab.value, account.canCurate));
const excludedCounts = ref({ songs: 0, videos: 0 });
const counts = computed(() => ({
  ...reviewCounts(combined.value, reports.value),
  rejected: excludedCounts.value.songs + excludedCounts.value.videos,
}));
const archiveSearch = ref("");
let searchTerm = "";
function emptyPage() {
  return {
    ids: [] as string[],
    after: null as string | null,
    loaded: false,
    loading: false,
    error: "",
  };
}
const pages = {
  song: shallowReactive(emptyPage()),
  video: shallowReactive(emptyPage()),
};
let archiveGeneration = 0;
// 同一次分页读取期间本地已保存的行优先使用写入回执。
const archiveWrites = new Map<ExcludedKind, Set<string>>();
const bySong = computed(
  () => new Map(snapshot.value.songs.map((s) => [s.id, s])),
);
const byVideo = computed(
  () => new Map(snapshot.value.videos.map((v) => [v.id, v])),
);
const allSongs = computed(() => combined.value.songs);
const choices = computed(() =>
  allSongs.value.filter((song) => song.status !== "excluded"),
);
const candidatesFor = computed(() => candidateLookup(choices.value));
const queueSnapshot = computed(() => {
  const current = combined.value;
  return {
    ...current,
    songs: allSongs.value,
    videos:
      tab.value === "rejected"
        ? pages.video.ids.flatMap((id) => byVideo.value.get(id) ?? [])
        : current.videos,
  };
});
const sortGeneration = ref(0);
const items = shallowRef<ReviewItem[]>([]);
watch(
  [tab, sortGeneration, queueSnapshot, reports, candidatesFor],
  ([section, refresh, data, open, candidates], [oldSection, oldRefresh]) => {
    const keepOrder =
      section === "unreviewed" &&
      section === oldSection &&
      refresh === oldRefresh;
    const rows = reviewQueue(data, open, section, candidates, !keepOrder);
    if (!keepOrder) {
      items.value = rows;
      return;
    }
    // 用最新条目替换原行，已处理的移出，新进入待审核的接在末尾。
    const remaining = new Map(rows.map((row) => [row.video.id, row]));
    const ordered: ReviewItem[] = [];
    for (const { video } of items.value) {
      const row = remaining.get(video.id);
      if (row) {
        ordered.push(row);
        remaining.delete(video.id);
      }
    }
    items.value = [...ordered, ...remaining.values()];
  },
  { immediate: true },
);
type ReviewEntry =
  | { readonly kind: "single"; readonly item: ReviewItem }
  | {
      readonly kind: "group";
      readonly bvid: string;
      readonly items: readonly ReviewItem[];
    };

// 同 BV 多分 P 聚成一组，位置取组里最靠前分 P 的原位，组内按 P 号排
const entries = computed<ReviewEntry[]>(() => {
  const byBvid = new Map<string, ReviewItem[]>();
  for (const item of items.value) {
    const list = byBvid.get(item.video.bvid);
    if (list) list.push(item);
    else byBvid.set(item.video.bvid, [item]);
  }
  const seen = new Set<string>();
  const result: ReviewEntry[] = [];
  for (const item of items.value) {
    const peers = byBvid.get(item.video.bvid)!;
    if (peers.length > 1) {
      if (seen.has(item.video.bvid)) continue;
      seen.add(item.video.bvid);
      result.push({
        kind: "group",
        bvid: item.video.bvid,
        items: [...peers].sort(
          (a, b) =>
            a.video.page - b.video.page || a.video.id.localeCompare(b.video.id),
        ),
      });
    } else {
      result.push({ kind: "single", item });
    }
  }
  return result;
});
const visibleEntries = computed(() =>
  tab.value === "rejected"
    ? entries.value
    : entries.value.slice(0, limit.value),
);
const visible = computed(() =>
  visibleEntries.value.flatMap((entry) =>
    entry.kind === "group" ? entry.items : [entry.item],
  ),
);
const songsOut = computed(() =>
  pages.song.ids.flatMap((id) => bySong.value.get(id) ?? []),
);
const selectable = computed(() =>
  visible.value.filter((item) => !processing.value.has(item.video.id)),
);
const allChecked = computed(
  () =>
    selectable.value.length > 0 &&
    selectable.value.every((item) => selected.value.has(item.video.id)),
);
const someChecked = computed(
  () => selected.value.size > 0 && !allChecked.value,
);

const fold = (value: string) => value.normalize("NFKC").toLowerCase();
const matches = computed(() => {
  const terms = fold(query.value).trim().split(/\s+/u).filter(Boolean);
  if (!terms.length) return [];
  return choices.value
    .filter((song) => {
      const words = fold(
        [
          song.title,
          ...song.aliases,
          ...(song.keywords ?? []),
          ...song.artists,
        ].join(" "),
      );
      return terms.every((term) => words.includes(term));
    })
    .slice(0, 8);
});

watch(tab, () => {
  selected.value = new Set();
  expandedGroups.value = new Set();
  limit.value = 100;
  closeForms();
  archiveSearch.value = "";
  resetArchive();
  openArchive();
});
let request = 0;
let active = false;
let reading = false;
let reloadWhenIdle = false;
let publicCatalogDirty = false;

function refreshPublicCatalog() {
  if (!active && !processing.value.size && publicCatalogDirty) {
    publicCatalogDirty = false;
    void catalog.reload();
  }
}
async function load() {
  if (processing.value.size) {
    reloadWhenIdle = true;
    return;
  }
  const ticket = ++request;
  reading = true;
  reloadWhenIdle = false;
  if (!loaded.value) loading.value = true;
  try {
    const {
      snapshot: library,
      reports: open,
      excludedCounts: total,
    } = await readReviewQueue();
    if (ticket !== request) return;
    // 待审核的资源从公开曲库取：先同步到不早于队列的版本，同步失败就不显示不完整的队列
    await catalog.reload();
    if (ticket !== request) return;
    if (catalog.error) throw new Error(catalog.error);
    snapshot.value = library;
    queueVersion.value = library.version;
    written.value = new Map();
    reports.value = open;
    sortGeneration.value++;
    excludedCounts.value = total;
    // 先标记已载入，combined 才会并入本地曲库，角标按完整数据同步
    loaded.value = true;
    reviewBadge.sync(combined.value, open);
    resetArchive();
    error.value = "";
    const ids = new Set(combined.value.videos.map((video) => video.id));
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)));
    if (choosing.value && !ids.has(choosing.value)) {
      choosing.value = "";
      query.value = "";
    }
    if (creating.value && !ids.has(creating.value)) creating.value = "";
  } catch (cause) {
    if (ticket === request) error.value = errorMessage(cause);
  } finally {
    if (ticket === request) {
      reading = false;
      loading.value = false;
      openArchive();
    }
  }
}
onActivated(() => {
  active = true;
  sortGeneration.value++;
  void load();
});
onDeactivated(() => {
  active = false;
  expandedGroups.value = new Set();
  resetArchive();
  request++;
  reading = false;
  closeForms();
  refreshPublicCatalog();
});

function resetArchive() {
  archiveGeneration++;
  archiveWrites.clear();
  Object.assign(pages.song, emptyPage());
  Object.assign(pages.video, emptyPage());
  searchTerm = archiveSearch.value.trim();
}
function openArchive() {
  if (
    !active ||
    !loaded.value ||
    tab.value !== "rejected" ||
    reading ||
    processing.value.size
  )
    return;
  for (const kind of ["song", "video"] as const) {
    const page = pages[kind];
    if (!page.loaded && !page.loading && !page.error) void archivePage(kind);
  }
}
function searchArchive() {
  selected.value.clear();
  expandedGroups.value = new Set();
  closeForms();
  resetArchive();
  openArchive();
}
async function archivePage(kind: ExcludedKind) {
  const page = pages[kind];
  if (page.loading || (page.loaded && !page.after)) return;
  const generation = archiveGeneration;
  const changed = new Set<string>();
  archiveWrites.set(kind, changed);
  page.loading = true;
  page.error = "";
  try {
    const result = await readExcluded(kind, searchTerm, page.after);
    if (generation !== archiveGeneration) return;
    const songs = new Map(bySong.value),
      videos = new Map(byVideo.value);
    const uploaders = new Map(snapshot.value.uploaders.map((u) => [u.mid, u]));
    for (const song of result.songs)
      if (!changed.has(song.id)) songs.set(song.id, song);
    for (const video of result.videos)
      if (!changed.has(video.id)) videos.set(video.id, video);
    for (const uploader of result.uploaders)
      uploaders.set(uploader.mid, uploader);
    snapshot.value = {
      ...snapshot.value,
      songs: [...songs.values()],
      videos: [...videos.values()],
      uploaders: [...uploaders.values()],
    };
    const ids =
      kind === "song"
        ? result.songs
            .filter((s) => songs.get(s.id)?.status === "excluded")
            .map((s) => s.id)
        : result.videos
            .filter((v) => videos.get(v.id)?.status === "rejected")
            .map((v) => v.id);
    page.ids = [...new Set([...page.ids, ...ids])];
    page.loaded = true;
    page.after = result.nextCursor;
  } catch (cause) {
    if (generation === archiveGeneration) page.error = errorMessage(cause);
  } finally {
    if (generation === archiveGeneration) {
      page.loading = false;
      archiveWrites.delete(kind);
    }
  }
}

async function act(
  ids: readonly string[],
  operation: () => Promise<void>,
  done: string,
) {
  if (!ids.length || ids.some((id) => processing.value.has(id))) return;
  for (const id of ids) {
    processing.value.add(id);
    selected.value.delete(id);
  }
  // 切回页面时可能仍在刷新。旧快照不能覆盖刚保存的记录。
  if (reading) {
    request++;
    reading = false;
    reloadWhenIdle = true;
  }
  try {
    await operation();
    if (active) notify(done);
    if (ids.includes(choosing.value) || ids.includes(creating.value))
      closeForms();
  } catch (cause) {
    if (active) notify(errorMessage(cause), "error");
    reloadWhenIdle = true;
  } finally {
    publicCatalogDirty = true;
    for (const id of ids) processing.value.delete(id);
    if (active && reloadWhenIdle && !processing.value.size) void load();
    else openArchive();
    refreshPublicCatalog();
  }
}

function applySaved(result: CatalogChangeResult) {
  const current = snapshot.value;
  const songs = new Map(bySong.value);
  let songsChanged = false;
  const videos = new Map(current.videos.map((video) => [video.id, video]));
  const closedReports = new Set<string>();
  const saved = new Map(written.value);
  for (const record of result.records) {
    saved.set(record.id, result.version);
    for (const changed of archiveWrites.values()) changed.add(record.id);
    if ("artists" in record) {
      songsChanged = true;
      const wasExcluded = songs.get(record.id)?.status === "excluded";
      excludedCounts.value.songs +=
        Number(record.status === "excluded") - Number(wasExcluded);
      if (wasExcluded && record.status !== "excluded")
        pages.song.ids = pages.song.ids.filter((id) => id !== record.id);
      songs.set(record.id, record);
    } else if ("bvid" in record) {
      const wasRejected = videos.get(record.id)?.status === "rejected";
      excludedCounts.value.videos +=
        Number(record.status === "rejected") - Number(wasRejected);
      if (wasRejected && record.status !== "rejected")
        pages.video.ids = pages.video.ids.filter((id) => id !== record.id);
      if (
        record.status === "rejected" &&
        videos.get(record.id)?.status !== "rejected"
      )
        closedReports.add(record.id);
      videos.set(record.id, withUrl(record));
    } else if (record.updatedAt === null) {
      const removed = videos.get(record.id);
      if (removed) {
        if (removed.status === "rejected") {
          excludedCounts.value.videos--;
          pages.video.ids = pages.video.ids.filter((id) => id !== record.id);
        }
        videos.delete(record.id);
        closedReports.add(record.id);
      }
    }
  }
  if (closedReports.size)
    reports.value = reports.value.filter(
      (report) => !closedReports.has(report.videoId),
    );
  snapshot.value = {
    ...current,
    version:
      BigInt(result.version) > BigInt(current.version)
        ? result.version
        : current.version,
    songs: songsChanged ? [...songs.values()] : current.songs,
    videos: [...videos.values()],
  };
  written.value = saved;
  reviewBadge.sync(combined.value, reports.value);
}

const save = (ids: readonly string[], changes: CatalogChange[], done: string) =>
  act(ids, async () => applySaved(await saveChanges(changes)), done);

const update = (item: ReviewItem, data: Record<string, unknown>) =>
  ({
    type: "video.update",
    id: item.video.id,
    expected: item.video.updatedAt,
    data,
  }) as CatalogChange;

function restoreSong(song: CatalogSnapshot["songs"][number]) {
  void save(
    [song.id],
    [
      {
        type: "song.update",
        id: song.id,
        expected: song.updatedAt,
        data: { status: "active" },
      } as CatalogChange,
    ],
    "已恢复「" + song.title + "」",
  );
}

function review(
  list: readonly ReviewItem[],
  value: "reviewed" | "rejected" | "unreviewed",
) {
  if (!list.length) return;
  const label =
    value === "reviewed"
      ? "已通过"
      : value === "rejected"
        ? "已排除"
        : tab.value === "pending"
          ? "已转待审核"
          : "已撤销排除";
  void save(
    list.map((item) => item.video.id),
    list.map((item) => update(item, { status: value })),
    label + " " + list.length + " 个资源",
  );
}
function ignore(list: readonly ReviewItem[]) {
  if (!list.length) return;
  void save(
    list.map((item) => item.video.id),
    list.map((item): CatalogChange => ({
      type: "video.delete",
      id: item.video.id,
      expected: item.video.updatedAt,
    })),
    "已忽略 " + list.length + " 个资源",
  );
}
function resolve(list: readonly ReviewItem[]) {
  if (!list.length) return;
  const ids = list.map((item) => item.video.id);
  void act(
    ids,
    async () => {
      await resolveReports(ids);
      const closed = new Set(ids);
      reports.value = reports.value.filter(
        (report) => !closed.has(report.videoId),
      );
      reviewBadge.sync(combined.value, reports.value);
    },
    "已处理：" + list.length + " 个资源的报错",
  );
}
const picked = () =>
  items.value.filter((item) => selected.value.has(item.video.id));

function attach(item: ReviewItem, songId: string, title: string) {
  void save(
    [item.video.id],
    [update(item, { songId })],
    "已关联到「" + title + "」",
  );
}
function detach(item: ReviewItem) {
  void save([item.video.id], [update(item, { songId: null })], "已解除关联");
}
async function startCreate(item: ReviewItem) {
  closeForms();
  creating.value = item.video.id;
  newTitle.value = (item.video.partTitle || item.video.title).trim();
  newArtists.value = [];
  await nextTick();
  titleInput.value[0]?.focus();
}
function create(item: ReviewItem) {
  const artistsField = createArtistsInput.value[0];
  if (artistsField && !artistsField.commit()) {
    notify("演唱者单条最多 200 字，最多 50 项", "error");
    artistsField.focus();
    return;
  }
  const title = newTitle.value.trim();
  if (!title) return;
  const id = localId("s");
  void save(
    [item.video.id],
    [
      {
        type: "song.create",
        id,
        data: { title, artists: normalizeTagList(newArtists.value) },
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
    checked ? selectable.value.map((item) => item.video.id) : [],
  );
}
function groupSelection(group: Extract<ReviewEntry, { kind: "group" }>) {
  const available = group.items.filter(
    (item) => !processing.value.has(item.video.id),
  );
  const pickedCount = group.items.filter((item) =>
    selected.value.has(item.video.id),
  ).length;
  const all =
    available.length > 0 &&
    available.every((item) => selected.value.has(item.video.id));
  return {
    pickedCount,
    all,
    some: pickedCount > 0 && !all,
    disabled: !available.length,
  };
}
function toggleGroup(
  group: Extract<ReviewEntry, { kind: "group" }>,
  checked: boolean,
) {
  const next = new Set(selected.value);
  for (const item of group.items) {
    if (processing.value.has(item.video.id)) continue;
    if (checked) next.add(item.video.id);
    else next.delete(item.video.id);
  }
  selected.value = next;
}
function toggleGroupOpen(bvid: string) {
  const next = new Set(expandedGroups.value);
  if (!next.delete(bvid)) next.add(bvid);
  expandedGroups.value = next;
}
const groupUploaderMid = (group: Extract<ReviewEntry, { kind: "group" }>) =>
  group.items.find((item) => item.video.uploaderMid)?.video.uploaderMid;

const videoLink = (item: ReviewItem) =>
  "https://www.bilibili.com/video/" +
  item.video.bvid +
  "/" +
  (item.video.page > 1 ? "?p=" + item.video.page : "");
const duration = (seconds: number | null) =>
  seconds === null
    ? ""
    : Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
// 人声：资源的 vocal 字段，三选一
const vocalNames: Record<Vocal, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  unknown: "未标注人声",
};
const vocalOf = (item: ReviewItem) => item.video.vocal;
function setVocal(item: ReviewItem, vocal: string) {
  if (vocal === vocalOf(item) || !(vocal in vocalNames)) return;
  void save(
    [item.video.id],
    [update(item, { vocal: vocal as Vocal })],
    "已改为 " + vocalNames[vocal as Vocal],
  );
}
// 未关联歌曲、未标注人声由关联槽和人声下拉框本身提示，这里只标其余的
const badgeReasons = (item: ReviewItem) =>
  item.reasons.filter((reason) => reason !== "unlinked" && reason !== "vocal");
function reasonText(item: ReviewItem, reason: ReviewReason) {
  const seconds = item.video.durationSec;
  if (reason === "duration" && seconds !== null)
    return (
      (seconds < NORMAL_DURATION.min ? "时长过短（" : "时长超限（") +
      duration(seconds) +
      "）"
    );
  return reasonNames[reason];
}
const hints: Record<ReviewTab, string> = {
  pending: "暂未在曲库显示，确认属于卡拉 OK 后放行或排除；排除后不会再收录",
  unreviewed: "未审核资源已在曲库显示，审核通过后移除「未审核」标记",
  reported:
    "先在下方改正（例如更换关联歌曲），再标为已处理。处理报错不影响审核状态",
  rejected:
    "已排除的资源和已删除的导入歌曲不在曲库显示，也不会重新收录。资源撤销排除后回到待审核，歌曲恢复后回到曲库",
};
const emptyText = {
  pending: "没有待入库的资源",
  unreviewed: "没有待审核的资源",
  reported: "没有未处理的报错",
  rejected: "没有已排除的记录",
};
</script>

<template>
  <section class="review-page" data-review-page>
    <div class="review-panel">
      <header class="review-head">
        <nav class="review-tabs" aria-label="审核分类">
          <button
            v-for="item in reviewTabs"
            :key="item.id"
            type="button"
            :aria-current="tab === item.id ? 'page' : undefined"
            :data-review-tab="item.id"
            @click="tab = item.id"
          >
            {{ item.label
            }}<span
              v-if="loading && !loaded"
              class="sk sk-soft tab-sk"
              aria-hidden="true"
            ></span
            ><span
              v-else
              class="tab-count"
              :data-alert="
                item.id === 'reported' && counts.reported ? '' : undefined
              "
              >{{ counts[item.id] }}</span
            >
          </button>
        </nav>
        <div v-if="visible.length" class="review-batch">
          <template v-if="selected.size">
            <span class="picked">已选 {{ selected.size }} 项</span>
            <template v-if="actions.approve">
              <button
                type="button"
                class="good"
                data-batch-approve
                :disabled="!picked().length"
                @click="review(picked(), 'reviewed')"
              >
                <AtlasIcon name="check" />批量通过
              </button>
              <button
                v-if="actions.stage"
                type="button"
                class="to-unreviewed"
                data-batch-unreviewed
                :disabled="!picked().length"
                @click="review(picked(), 'unreviewed')"
              >
                批量转待审核
              </button>
              <button
                v-if="actions.reject"
                type="button"
                data-batch-reject
                :disabled="!picked().length"
                @click="review(picked(), 'rejected')"
              >
                批量排除
              </button>
              <button
                v-if="actions.ignore"
                type="button"
                class="quiet-ignore"
                data-batch-ignore
                :disabled="!picked().length"
                @click="ignore(picked())"
              >
                批量忽略
              </button>
            </template>
            <button
              v-else-if="actions.resolve"
              type="button"
              class="good"
              data-batch-resolve
              :disabled="!picked().length"
              @click="resolve(picked())"
            >
              <AtlasIcon name="check" />批量标为已处理
            </button>
            <button
              v-else-if="actions.restore"
              type="button"
              data-batch-restore
              :disabled="!picked().length"
              @click="review(picked(), 'unreviewed')"
            >
              批量撤销排除
            </button>
          </template>
          <label class="check-all wide-only"
            ><input
              type="checkbox"
              :checked="allChecked"
              :disabled="!selectable.length"
              :indeterminate="someChecked"
              @change="toggleAll(($event.target as HTMLInputElement).checked)"
            />全选</label
          >
        </div>
      </header>

      <div class="tab-hint">
        <span class="hint-text"
          >{{ hints[tab]
          }}{{
            account.canCurate ? "" : "。排除、撤销排除和处理报错要受信任账号"
          }}</span
        >
        <span
          v-if="tab === 'unreviewed' && items.length"
          class="sort-hint"
          data-sort-hint
          ><AtlasIcon name="sort" />按完整度由低到高</span
        >
        <label v-if="visible.length" class="check-all narrow-only"
          ><input
            type="checkbox"
            :checked="allChecked"
            :disabled="!selectable.length"
            :indeterminate="someChecked"
            @change="toggleAll(($event.target as HTMLInputElement).checked)"
          />全选</label
        >
      </div>
      <form
        v-if="tab === 'rejected'"
        class="archive-search"
        @submit.prevent="searchArchive"
      >
        <input
          type="search"
          v-model="archiveSearch"
          aria-label="搜索已排除标题"
          placeholder="搜索歌曲或资源标题"
        />
        <button type="submit">搜索</button>
      </form>
      <div v-if="error && loaded" class="load-error" role="alert">
        <AtlasIcon name="alert" />
        <span>刷新失败，当前显示上次载入的内容：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>
      <ul
        v-if="loading && !loaded"
        class="review-list review-skeleton"
        data-skeleton
        aria-busy="true"
        aria-label="审核列表正在载入"
      >
        <li
          v-for="[w1, w2] in [
            ['78%', '88%'],
            ['64%', '74%'],
            ['84%', '82%'],
            ['70%', '66%'],
          ]"
          :key="w1"
          class="sk-rev-row"
        >
          <span
            class="sk sk-rev-check"
            style="inline-size: 16px; block-size: 16px; border-radius: 4px"
          ></span>
          <div class="sk-rev-main">
            <span
              class="sk"
              :style="{ inlineSize: w1, blockSize: '15px' }"
            ></span>
            <div class="sk-rev-meta">
              <span
                class="sk sk-soft"
                style="inline-size: 68px; block-size: 12px"
              ></span>
              <span
                class="sk sk-soft"
                style="inline-size: 42px; block-size: 12px"
              ></span>
              <span class="sk sk-tag" style="inline-size: 48px"></span>
            </div>
          </div>
          <span
            class="sk"
            :style="{ inlineSize: w2, blockSize: '30px', borderRadius: '6px' }"
          ></span>
          <div class="sk-rev-ops">
            <span class="sk sk-btn" style="inline-size: 76px"></span>
            <span class="sk sk-btn" style="inline-size: 56px"></span>
          </div>
        </li>
      </ul>
      <div v-else-if="error && !loaded" class="empty-error" role="alert">
        <AtlasIcon name="alert" />
        <span>审核列表载入失败：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>
      <p
        v-else-if="
          !items.length &&
          (tab !== 'rejected' ||
            (!songsOut.length && pages.song.loaded && pages.video.loaded))
        "
        class="empty"
      >
        {{
          tab === "rejected" && searchTerm
            ? "没有匹配的歌曲或资源"
            : emptyText[tab]
        }}
      </p>
      <template v-if="tab === 'rejected' && songsOut.length">
        <h3 class="list-label">歌曲 {{ excludedCounts.songs }}</h3>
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
                formatArtists(song.artists) || "未填写演唱者"
              }}</span>
            </div>
            <div class="item-actions">
              <button
                v-if="account.canCurate"
                type="button"
                :data-restore-song="song.id"
                :disabled="processing.has(song.id)"
                @click="restoreSong(song)"
              >
                恢复
              </button>
            </div>
          </li>
        </ul>
      </template>

      <template v-if="tab === 'rejected'">
        <p v-if="pages.song.error" role="alert">
          {{ pages.song.error }}
          <button @click="archivePage('song')">重试</button>
        </p>
        <button
          v-else-if="pages.song.after || pages.song.loading"
          type="button"
          class="ghost more"
          :disabled="pages.song.loading"
          @click="archivePage('song')"
        >
          {{ pages.song.loading ? "正在载入歌曲…" : "更多歌曲" }}
        </button>
        <h3 v-if="items.length" class="list-label">
          资源 {{ excludedCounts.videos }}
        </h3>
      </template>
      <ul v-if="visibleEntries.length" class="review-list">
        <li
          v-for="entry in visibleEntries"
          :key="
            entry.kind === 'group' ? 'g:' + entry.bvid : entry.item.video.id
          "
          :class="entry.kind === 'group' ? 'review-group' : undefined"
          :data-review-group="entry.kind === 'group' ? entry.bvid : undefined"
        >
          <div
            v-if="entry.kind === 'group'"
            class="group-head"
            :class="{ selected: groupSelection(entry).all }"
          >
            <input
              type="checkbox"
              class="item-check"
              :aria-label="'选择整组 ' + entry.items[0]!.video.title"
              :data-check-group="entry.bvid"
              :checked="groupSelection(entry).all"
              :indeterminate="groupSelection(entry).some"
              :disabled="groupSelection(entry).disabled"
              @change="
                toggleGroup(entry, ($event.target as HTMLInputElement).checked)
              "
            />
            <div class="item-main">
              <div class="title-row">
                <a
                  class="item-title"
                  :href="'https://www.bilibili.com/video/' + entry.bvid + '/'"
                  target="_blank"
                  rel="noreferrer"
                  :title="entry.items[0]!.video.title"
                  ><span>{{ entry.items[0]!.video.title }}</span
                  ><AtlasIcon name="external"
                /></a>
                <span
                  class="group-badge"
                  :class="{
                    'is-picked': groupSelection(entry).pickedCount > 0,
                  }"
                  :data-group-badge="entry.bvid"
                  >{{
                    groupSelection(entry).pickedCount > 0
                      ? "已选 " +
                        groupSelection(entry).pickedCount +
                        "/" +
                        entry.items.length +
                        "P"
                      : entry.items.length + "P"
                  }}</span
                >
              </div>
              <div class="item-meta">
                <div class="item-meta-line">
                  <span v-if="groupUploaderMid(entry)" class="meta-up"
                    ><a
                      :href="
                        'https://space.bilibili.com/' + groupUploaderMid(entry)
                      "
                      target="_blank"
                      rel="noreferrer"
                      ><span class="wide-only">UP 主：</span
                      >{{
                        uploaderName(uploaders, groupUploaderMid(entry)!)
                      }}</a
                    ></span
                  >
                  <span class="bvid">{{ entry.bvid }}</span>
                </div>
              </div>
            </div>
            <button
              type="button"
              class="group-toggle"
              :aria-expanded="expandedGroups.has(entry.bvid)"
              :data-toggle-group="entry.bvid"
              @click="toggleGroupOpen(entry.bvid)"
            >
              {{
                expandedGroups.has(entry.bvid)
                  ? "收起"
                  : "展开 " + entry.items.length + "P"
              }}<AtlasIcon name="chevron" />
            </button>
          </div>
          <div
            v-for="item in entry.kind === 'group'
              ? expandedGroups.has(entry.bvid)
                ? entry.items
                : []
              : [entry.item]"
            :key="item.video.id"
            class="review-item"
            :class="{
              selected: selected.has(item.video.id),
              'is-part': entry.kind === 'group',
            }"
            :data-review-item="item.video.id"
          >
            <input
              type="checkbox"
              class="item-check"
              :aria-label="
                '选择 ' +
                (entry.kind === 'group'
                  ? 'P' +
                    item.video.page +
                    ' ' +
                    (item.video.partTitle || item.video.title)
                  : item.video.title)
              "
              :checked="selected.has(item.video.id)"
              :disabled="processing.has(item.video.id)"
              @change="
                toggle(
                  item.video.id,
                  ($event.target as HTMLInputElement).checked,
                )
              "
            />
            <div class="item-main">
              <div class="title-row">
                <span v-if="entry.kind === 'group'" class="part-tag"
                  >P{{ item.video.page }}</span
                >
                <a
                  class="item-title"
                  :href="videoLink(item)"
                  target="_blank"
                  rel="noreferrer"
                  :title="
                    entry.kind !== 'group' && distinctPartTitle(item.video)
                      ? item.video.title + ' · ' + distinctPartTitle(item.video)
                      : item.video.title
                  "
                  ><span v-if="entry.kind === 'group'">{{
                    item.video.partTitle || item.video.title
                  }}</span
                  ><span v-else>{{ item.video.title }}</span
                  ><AtlasIcon name="external"
                /></a>
                <span
                  v-for="reason in badgeReasons(item)"
                  :key="reason"
                  class="reason"
                  :data-reason="reason"
                  ><AtlasIcon name="alert" />{{
                    reasonText(item, reason)
                  }}</span
                >
              </div>
              <div
                v-if="entry.kind !== 'group' && distinctPartTitle(item.video)"
                class="item-part-line"
              >
                <span v-if="item.video.page > 1" class="item-part-page"
                  >P{{ item.video.page }}</span
                >
                <span
                  class="item-part"
                  :title="distinctPartTitle(item.video)"
                  >{{ distinctPartTitle(item.video) }}</span
                >
              </div>
              <div class="item-meta">
                <div class="item-meta-line">
                  <span
                    v-if="item.video.durationSec !== null"
                    class="meta-dur"
                    >{{ duration(item.video.durationSec) }}</span
                  >
                  <template v-if="entry.kind !== 'group'">
                    <span v-if="item.video.uploaderMid" class="meta-up"
                      ><a
                        :href="
                          'https://space.bilibili.com/' + item.video.uploaderMid
                        "
                        target="_blank"
                        rel="noreferrer"
                        ><span class="wide-only">UP 主：</span
                        >{{
                          uploaderName(uploaders, item.video.uploaderMid)
                        }}</a
                      ></span
                    >
                    <span class="bvid"
                      >{{ item.video.bvid
                      }}<template
                        v-if="
                          item.video.page > 1 && !distinctPartTitle(item.video)
                        "
                      >
                        P{{ item.video.page }}</template
                      ></span
                    >
                  </template>
                  <select
                    class="vocal-select wide-only"
                    aria-label="人声"
                    :data-vocal="vocalOf(item)"
                    :data-vocal-video="item.video.id"
                    :value="vocalOf(item)"
                    :disabled="processing.has(item.video.id)"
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
                </div>
                <span
                  v-if="
                    tab === 'reported' && item.video.status === 'unreviewed'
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
                    :disabled="processing.has(item.video.id)"
                    type="text"
                    placeholder="输入歌名、别名或演唱者"
                    aria-label="搜索歌曲"
                    @keydown.esc="closeForms"
                  />
                  <button
                    v-if="query"
                    type="button"
                    class="clear"
                    :disabled="processing.has(item.video.id)"
                    aria-label="清空"
                    @click="query = ''"
                  >
                    <AtlasIcon name="close" />
                  </button>
                  <button
                    type="button"
                    class="ghost"
                    :disabled="processing.has(item.video.id)"
                    @click="closeForms"
                  >
                    取消
                  </button>
                </div>
                <ul v-if="matches.length" class="search-results">
                  <li v-for="song in matches" :key="song.id">
                    <button
                      type="button"
                      :disabled="
                        processing.has(item.video.id) ||
                        song.id === item.song?.id
                      "
                      @click="attach(item, song.id, song.title)"
                    >
                      <span class="song-name">
                        <b>{{ song.title }}</b>
                        <small v-if="song.artists.length">{{
                          formatArtists(song.artists)
                        }}</small>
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
                    :disabled="processing.has(item.video.id)"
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
                      :disabled="processing.has(item.video.id)"
                      name="songTitle"
                      @keydown.esc="closeForms"
                  /></label>
                  <TagInput
                    ref="createArtistsInput"
                    v-model="newArtists"
                    label="演唱者"
                    name="songArtists"
                    sortable
                    :disabled="processing.has(item.video.id)"
                    @escape="closeForms"
                  />
                </div>
                <div class="create-foot">
                  <button
                    type="button"
                    :disabled="processing.has(item.video.id)"
                    @click="closeForms"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    class="primary-button"
                    :disabled="
                      processing.has(item.video.id) || !newTitle.trim()
                    "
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
                  <small v-if="item.song.artists.length">{{
                    formatArtists(item.song.artists)
                  }}</small>
                </span>
                <button
                  type="button"
                  class="ghost"
                  :disabled="processing.has(item.video.id)"
                  @click="startChoose(item)"
                >
                  更换
                </button>
                <button
                  type="button"
                  class="ghost"
                  :disabled="processing.has(item.video.id)"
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
                    :disabled="processing.has(item.video.id)"
                    @click="startChoose(item)"
                  >
                    <AtlasIcon name="search" />选择歌曲
                  </button>
                  <button
                    type="button"
                    class="small"
                    data-create-song
                    :disabled="processing.has(item.video.id)"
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
                    <small v-if="song.artists.length">{{
                      formatArtists(song.artists)
                    }}</small>
                  </span>
                  <button
                    type="button"
                    class="attach"
                    :data-attach-to="song.id"
                    :disabled="processing.has(item.video.id)"
                    @click="attach(item, song.id, song.title)"
                  >
                    关联
                  </button>
                </div>
              </div>
            </div>

            <div
              class="item-actions"
              :class="{
                'has-stage': actions.stage,
                'is-member': actions.stage && !actions.reject,
              }"
            >
              <!-- 窄屏：人声放到底部一行左侧，与操作按钮同排 -->
              <select
                class="vocal-select narrow-only"
                aria-label="人声"
                :data-vocal="vocalOf(item)"
                :value="vocalOf(item)"
                :disabled="processing.has(item.video.id)"
                @change="
                  setVocal(item, ($event.target as HTMLSelectElement).value)
                "
              >
                <option v-for="(name, id) in vocalNames" :key="id" :value="id">
                  {{ name }}
                </option>
              </select>
              <template v-if="actions.approve">
                <button
                  type="button"
                  class="good"
                  :data-approve-video="item.video.id"
                  :disabled="processing.has(item.video.id)"
                  @click="review([item], 'reviewed')"
                >
                  <AtlasIcon name="check" />通过
                </button>
                <button
                  v-if="actions.stage"
                  type="button"
                  class="to-unreviewed"
                  :data-unreviewed-video="item.video.id"
                  :disabled="processing.has(item.video.id)"
                  @click="review([item], 'unreviewed')"
                >
                  转待审核
                </button>
                <button
                  v-if="actions.reject"
                  type="button"
                  class="neutral-danger"
                  :data-reject-video="item.video.id"
                  :disabled="processing.has(item.video.id)"
                  @click="review([item], 'rejected')"
                >
                  排除
                </button>
                <button
                  v-if="actions.ignore"
                  type="button"
                  class="quiet-ignore"
                  :data-ignore-video="item.video.id"
                  :disabled="processing.has(item.video.id)"
                  @click="ignore([item])"
                >
                  忽略
                </button>
              </template>
              <button
                v-else-if="actions.resolve"
                type="button"
                class="good"
                :data-resolve-video="item.video.id"
                :disabled="processing.has(item.video.id)"
                @click="resolve([item])"
              >
                <AtlasIcon name="check" />已处理
              </button>
              <button
                v-else-if="actions.restore"
                type="button"
                :data-restore-video="item.video.id"
                :disabled="processing.has(item.video.id)"
                @click="review([item], 'unreviewed')"
              >
                撤销排除
              </button>
            </div>
          </div>
        </li>
      </ul>
      <template v-if="tab === 'rejected'">
        <p v-if="pages.video.error" role="alert">
          {{ pages.video.error }}
          <button @click="archivePage('video')">重试</button>
        </p>
        <button
          v-else-if="pages.video.after || pages.video.loading"
          type="button"
          class="ghost more"
          :disabled="pages.video.loading"
          @click="archivePage('video')"
        >
          {{ pages.video.loading ? "正在载入资源…" : "更多资源" }}
        </button>
      </template>
      <button
        v-else-if="entries.length > limit"
        type="button"
        class="ghost more"
        @click="limit += 100"
      >
        显示更多（还有 {{ entries.length - limit }} 项）
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 克制：用中性灰底分层次；主题色只用于文字、图标和当前页签，不用主题色调出的浅色底 */
@layer components {
  .archive-search {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 8px 16px;
  }
  .archive-search input {
    min-width: 0;
    flex: 1;
  }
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
  .review-tabs button[aria-current="page"] .tab-count {
    color: var(--accent);
    font-weight: 600;
  }
  .tab-count[data-alert] {
    color: var(--danger);
    font-weight: 600;
  }
  .review-batch {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px 10px;
    margin-inline-start: auto;
    padding-block: 8px;
  }
  .check-all {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--secondary);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .picked {
    color: var(--secondary);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .picked ~ .check-all.wide-only {
    padding-inline-start: 10px;
    border-inline-start: 1px solid var(--line);
  }
  .tab-hint {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px 16px;
    margin: 0;
    padding: 8px 20px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
    font-size: 0.75rem;
  }
  .sort-hint {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 5px;
  }
  .sort-hint :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
  }
  .narrow-only {
    display: none;
  }
  .load-error,
  .empty-error {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 18px 0;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .empty-error {
    margin-block-end: 14px;
  }
  .load-error > :deep(svg),
  .empty-error > :deep(svg) {
    flex: none;
    color: var(--danger);
  }
  .load-error span,
  .empty-error span {
    flex: 1;
  }
  .tab-sk {
    inline-size: 18px;
    block-size: 13px;
    margin-inline-start: 6px;
  }
  .sk-rev-row {
    display: grid;
    grid-template-columns: 18px minmax(0, 1.4fr) minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px 14px;
    padding: 14px 20px;
    border-block-end: 1px solid var(--line);
  }
  .sk-rev-row:last-child {
    border-block-end: 0;
  }
  .sk-rev-main {
    display: grid;
    gap: 6px;
    min-inline-size: 0;
  }
  .sk-rev-meta,
  .sk-rev-ops {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  @media (max-width: 720px) {
    .sk-rev-row {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      padding: 13px 14px;
    }
    .sk-rev-check {
      display: none;
    }
    .sk-rev-ops {
      justify-content: flex-end;
    }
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
  .to-unreviewed {
    color: var(--accent);
  }
  .to-unreviewed:hover:not(:disabled) {
    color: var(--accent-hover);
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
  .quiet-ignore {
    min-block-size: var(--control-height);
    padding: 4px 9px;
    border-color: transparent;
    background: transparent;
    color: var(--muted);
    font-size: var(--text-small);
    font-weight: 500;
  }
  .quiet-ignore:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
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
  .review-list > li + li {
    border-block-start: 1px solid var(--line);
  }
  .review-item.selected {
    background: var(--subtle);
  }
  .review-group {
    display: block;
  }
  .group-head {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 15px 20px;
    background: var(--surface);
  }
  .group-head.selected {
    background: var(--subtle);
  }
  .group-badge {
    flex: none;
    padding: 1px 7px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--subtle);
    color: var(--secondary);
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .group-badge.is-picked {
    border-color: var(--accent);
    background: var(--surface);
    color: var(--accent);
    font-weight: 600;
  }
  .group-toggle {
    flex: none;
    min-block-size: 30px;
    padding: 0 10px;
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .group-toggle :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    transition: transform 150ms var(--ease-out);
  }
  .group-toggle[aria-expanded="true"] :deep(svg) {
    transform: rotate(180deg);
  }
  .review-item.is-part {
    padding-block: 13px;
    padding-inline: 44px 20px;
    border-block-start: 1px solid var(--line);
    background: color-mix(in srgb, var(--subtle) 45%, var(--surface));
  }
  .review-item.is-part.selected {
    background: var(--subtle);
  }
  .part-tag {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface);
    color: var(--secondary);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.5;
  }
  .item-check {
    margin-block-start: 5px;
  }
  .item-main {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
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
  .item-part-line {
    display: flex;
    align-items: baseline;
    min-inline-size: 0;
    margin-block-start: -5px;
    color: var(--secondary);
    font-size: var(--text-small);
    font-weight: 400;
  }
  .item-part-page {
    flex: none;
    color: var(--muted);
  }
  .item-part-page::after {
    content: "·";
    margin-inline: 5px;
  }
  .item-part {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    min-inline-size: 0;
    margin-block-start: -4px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .item-meta-line {
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .item-meta-line > span + span::before {
    content: "·";
    margin-inline: 8px;
  }
  .meta-dur {
    flex: none;
    white-space: nowrap;
  }
  .meta-up {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta-up > a {
    color: inherit;
    text-decoration: none;
  }
  .meta-up > a:hover {
    color: var(--accent);
  }
  .item-meta > .state,
  .item-meta > .dead {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .bvid {
    flex: 0 999999 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .item-meta-line > .bvid::before {
    font-family: var(--font);
  }
  /* 人声：自己画的小下拉框；还没标的用琥珀色虚线框，一眼看出缺什么 */
  .vocal-select {
    flex: none;
    inline-size: auto;
    min-block-size: 24px;
    margin-inline-start: 10px;
    padding: 0 22px 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background-color: var(--surface);
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23768096' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 6px center;
    color: var(--secondary);
    font-size: 0.75rem;
    font-weight: 500;
    appearance: none;
  }
  .vocal-select[data-vocal="on"] {
    color: var(--vocal-on);
    font-weight: 600;
  }
  .vocal-select[data-vocal="off"] {
    color: var(--vocal-off);
    font-weight: 600;
  }
  .vocal-select[data-vocal="unknown"] {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--warning) 45%, var(--line));
    color: var(--warning);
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
  .report-bar > span {
    min-inline-size: 0;
    overflow-wrap: anywhere;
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
    grid-template-columns: minmax(0, 1fr);
    min-inline-size: 0;
  }
  .song-name.inline {
    display: flex;
    flex: 1;
    align-items: baseline;
    gap: 0;
    min-inline-size: 0;
  }
  .song-name b {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .song-name small {
    min-inline-size: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .song-name.inline small {
    flex: 0 999999 auto;
  }
  .song-name.inline small::before {
    content: "";
    display: inline-block;
    inline-size: 8px;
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
    color: var(--warning);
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
    align-items: start;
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
  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
  }
  .title-row > .item-title {
    min-inline-size: 0;
  }
  /* 关联槽与人声框之外的问题（没有关键词、时长、失效）用琥珀色小标提示 */
  .reason {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    margin-inline-start: auto;
    padding: 1px 7px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--subtle);
    color: var(--warning);
    font-size: 0.72rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .reason + .reason {
    margin-inline-start: 0;
  }
  .reason :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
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
    overflow-wrap: anywhere;
  }
  .excluded-artist {
    margin-block-start: -6px;
    color: var(--muted);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  .item-actions button {
    min-inline-size: 64px;
    white-space: nowrap;
  }
  .item-actions .quiet-ignore {
    min-inline-size: 44px;
  }
  /* 仅待入库栏：桌面端 2×2 分组（普通账号 1×2 竖排），给标题与关联槽留宽 */
  .item-actions.has-stage {
    display: grid;
    grid-template-columns: repeat(2, minmax(76px, 1fr));
    gap: 6px 8px;
    align-self: flex-start;
  }
  .item-actions.has-stage.is-member {
    grid-template-columns: minmax(84px, auto);
  }
  .item-actions.has-stage button {
    min-inline-size: 0;
    padding-inline: 10px;
  }
  .more {
    display: flex;
    margin: 8px auto 12px;
  }

  @media (max-width: 720px) {
    .review-panel {
      display: flex;
      flex-direction: column;
    }
    .review-head {
      display: contents;
    }
    .review-item,
    .group-head {
      padding-inline: 14px;
    }
    .review-item.is-part {
      padding-inline: 24px 14px;
    }
    .tab-hint {
      order: -2;
      padding-inline: 14px;
    }
    .wide-only,
    .tab-hint .hint-text {
      display: none;
    }
    .tab-hint:not(:has(.sort-hint)) .hint-text {
      display: inline;
    }
    .narrow-only {
      display: revert;
    }
    .check-all.narrow-only {
      display: flex;
      flex: none;
      margin-inline-start: auto;
    }
    .review-tabs {
      order: -3;
      justify-content: space-between;
      gap: 0;
      padding-inline: 14px;
      border-block-end: 1px solid var(--line);
    }
    .review-batch {
      order: -1;
      justify-content: flex-start;
      margin-inline-start: 0;
      padding: 8px 14px;
      border-block-end: 1px solid var(--line);
      background: var(--surface);
    }
    .review-batch:not(:has(.picked)) {
      display: none;
    }
    .title-row {
      flex-wrap: wrap;
      row-gap: 4px;
    }
    .reason {
      margin-inline-start: 0;
    }
    .unlinked-head {
      flex-wrap: wrap;
      padding: 8px 10px;
    }
    .unlinked-head .muted {
      flex-basis: 100%;
    }
    .unlinked-head > button {
      flex: 1;
      justify-content: center;
    }
    .review-item,
    .group-head {
      flex-wrap: wrap;
    }
    .group-head > .group-toggle {
      margin-inline-start: 30px;
    }
    .item-main {
      flex-basis: calc(100% - 30px);
    }
    .item-actions {
      inline-size: 100%;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 6px;
    }
    .item-check ~ .item-actions {
      padding-inline-start: 30px;
    }
    .item-actions > .vocal-select {
      margin: 0 auto 0 0;
      min-block-size: 32px;
    }
    .item-actions button:not(.quiet-ignore) {
      min-inline-size: 48px;
      padding-inline: 8px;
    }
    .item-actions .quiet-ignore {
      min-inline-size: 40px;
      padding-inline: 6px;
    }
    .item-actions.has-stage {
      display: flex;
      gap: 4px;
    }
    .item-check ~ .item-actions.has-stage {
      padding-inline-start: 0;
    }
    .item-actions.has-stage > .vocal-select {
      padding-inline: 6px 19px;
      background-position: right 4px center;
    }
    .item-actions.has-stage button:not(.quiet-ignore) {
      min-inline-size: 42px;
      padding-inline: 6px;
      gap: 3px;
    }
    .item-actions.has-stage .quiet-ignore {
      min-inline-size: 34px;
      padding-inline: 5px;
    }
    .create-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
