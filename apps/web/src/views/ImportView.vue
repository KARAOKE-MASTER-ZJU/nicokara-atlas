<script setup lang="ts">
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  ref,
} from "vue";
import { importReviewLabel } from "@atlas/shared/rules/import-reviews";
import { formatArtists } from "@/domain/catalog/credits.ts";
import AppDialog from "@/components/ui/AppDialog.vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import { useNotice } from "@/composables/notice.ts";
import { ago } from "@/domain/status/format.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  applyCatalog,
  createWorker,
  discardCatalog,
  ignoreReview,
  listJobs,
  listSources,
  listWorkers,
  readPreview,
  restoreReview,
  revokeWorker,
  runSource,
  stopJob,
  updateSource,
  workerScopes,
} from "@/services/api/import-client.ts";
import type {
  CatalogPreview,
  ImportReviewEntry,
  ImportSource,
  Worker,
  WorkerJob,
  WorkerScope,
} from "@/services/api/import-client.ts";
import { readSiteStatus } from "@/services/api/status-client.ts";
import type { TaskRun } from "@/services/api/status-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useSubmissionStore } from "@/features/submissions/submission-store.ts";

const emit = defineEmits<{ openSong: [songId: string] }>();
const notify = useNotice();
const catalog = useCatalogStore();
const submissions = useSubmissionStore();
// 企划的显示顺序
const order = [
  "lovelive",
  "bandori",
  "imas",
  "ikonoijoy",
  "sakamichi",
  "ilife",
];
const workers = ref<Worker[]>([]);
const sources = ref<ImportSource[]>([]);
const jobs = ref<WorkerJob[]>([]);
const runs = ref<TaskRun[]>([]);
const loaded = ref(false);
const loading = ref(true);
const error = ref("");
const pendingIds = reactive(new Set<string>());
const now = ref(Date.now());

// 有采集在跑时刷新快一些；切走或页面不可见时停止轮询与监听
let timer: ReturnType<typeof setTimeout> | undefined;
let active = false;
let request = 0;

async function load() {
  const ticket = ++request;
  clearTimeout(timer);
  if (!loaded.value) loading.value = true;
  try {
    const [w, s, j, status] = await Promise.all([
      listWorkers(),
      listSources(),
      listJobs(),
      readSiteStatus(),
    ]);
    if (ticket !== request) return;
    workers.value = w;
    sources.value = [...s].sort(
      (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
    );
    jobs.value = j;
    runs.value = [...status.running];
    loaded.value = true;
    error.value = "";
    void refreshOpenPreviews(ticket);
  } catch (cause) {
    if (ticket === request) error.value = errorMessage(cause);
  } finally {
    if (ticket === request) {
      loading.value = false;
      now.value = Date.now();
      schedule();
    }
  }
}

function schedule() {
  clearTimeout(timer);
  if (!active || document.hidden) return;
  const busy = sources.value.some((source) => activeJob(source));
  timer = setTimeout(load, busy ? 4000 : 15000);
}
function onVisibility() {
  if (!active) return;
  if (document.hidden) clearTimeout(timer);
  else void load();
}
function stopPolling() {
  active = false;
  request++;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", onVisibility);
  adding.value = false;
}
onActivated(() => {
  active = true;
  document.addEventListener("visibilitychange", onVisibility);
  void load();
});
onDeactivated(stopPolling);
onBeforeUnmount(stopPolling);

async function act(
  id: string,
  operation: () => Promise<unknown>,
  done?: string,
  onError?: () => void,
) {
  if (pendingIds.has(id)) return;
  pendingIds.add(id);
  try {
    await operation();
    if (done) notify(done);
  } catch (cause) {
    onError?.();
    notify(errorMessage(cause), "error");
  } finally {
    pendingIds.delete(id);
  }
}

// —— 工作程序（一个 API Key 就是一个工作程序：企划导入、人声检测等）——
const onlineCount = computed(
  () => workers.value.filter((worker) => worker.online).length,
);
const adding = ref(false);
const addName = ref("");
const addScopes = ref<WorkerScope[]>(["import"]);
const added = ref<{ name: string; token: string } | null>(null);
const addBusy = ref(false);
function openAdd() {
  addName.value = "";
  addScopes.value = ["import"];
  added.value = null;
  adding.value = true;
}
async function submitAdd() {
  const name = addName.value.trim();
  if (!name || !addScopes.value.length || addBusy.value) return;
  addBusy.value = true;
  try {
    const worker = await createWorker(name, addScopes.value);
    added.value = { name: worker.name, token: worker.token };
    void load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    addBusy.value = false;
  }
}
async function copyToken() {
  if (!added.value) return;
  try {
    await navigator.clipboard.writeText(added.value.token);
    notify("已复制 API Key");
  } catch {
    notify("复制失败，请手动选中复制", "error");
  }
}
function revoke(worker: Worker) {
  if (
    !window.confirm(
      "吊销「" + worker.name + "」？它的 API Key 立即失效，不能恢复。",
    )
  )
    return;
  void act(
    worker.id,
    async () => {
      await revokeWorker(worker.id);
      workers.value = workers.value.filter((item) => item.id !== worker.id);
    },
    "已吊销「" + worker.name + "」",
  );
}
function workerDetail(worker: Worker) {
  if (!worker.lastSeenAt)
    return [ago(worker.createdAt, now.value) + "添加", "还没连接过"];
  return [
    "v" + (worker.version || "?"),
    "最近心跳 " + ago(worker.lastSeenAt, now.value),
  ];
}

// —— 企划 ——
const intervals = [
  { value: 24, label: "每天" },
  { value: 72, label: "每 3 天" },
  { value: 168, label: "每周" },
  { value: 336, label: "每 2 周" },
  { value: 720, label: "每月" },
];
function activeJob(source: ImportSource) {
  return jobs.value.find(
    (job) =>
      job.kind === "import:" + source.id &&
      (job.status === "queued" || job.status === "running"),
  );
}
function lastJob(source: ImportSource) {
  return jobs.value.find((job) => job.kind === "import:" + source.id);
}
function jobProgress(job: WorkerJob) {
  const run = runs.value.find((item) => item.id === job.runId);
  const total =
    typeof run?.progress.total === "number" ? run.progress.total : 0;
  if (!total) return null;
  const rawDone =
    typeof run?.progress.done === "number" ? run.progress.done : 0;
  const done = Math.min(rawDone, total);
  return { done, total, percent: Math.floor((done / total) * 100) };
}
const canCollect = (source: ImportSource) =>
  workers.value.some(
    (worker) =>
      worker.online && worker.capabilities.includes("import:" + source.id),
  );
const statusNames = {
  pending: "待确认",
  imported: "已导入",
  discarded: "已放弃",
  completed: "已完成",
  superseded: "已被新目录取代",
} as const;
const hasPendingSongs = (source: ImportSource) =>
  source.latest?.status === "pending" && source.latest.newSongs > 0;
const hasPendingReviews = (source: ImportSource) =>
  (source.latest?.reviews ?? 0) > 0;
// 待确认：还没导入的新歌，加上还没处理的核对项（每条也是一首歌）
const pendingCount = (source: ImportSource) =>
  (hasPendingSongs(source) ? source.latest!.newSongs : 0) +
  (source.latest?.reviews ?? 0);
function statusText(latest: NonNullable<ImportSource["latest"]>) {
  const label = statusNames[latest.status];
  return latest.status === "imported" && latest.result
    ? label + " " + latest.result.created.toLocaleString() + " 首"
    : label;
}
function change(
  source: ImportSource,
  data: Partial<Pick<ImportSource, "enabled" | "intervalHours" | "autoImport">>,
  onError?: () => void,
) {
  void act(
    source.id,
    async () => {
      const updated = await updateSource(source.id, data);
      sources.value = sources.value.map((item) =>
        item.id === source.id
          ? { ...item, ...updated, latest: item.latest }
          : item,
      );
    },
    undefined,
    onError,
  );
}
function collect(source: ImportSource) {
  void act(
    source.id,
    async () => {
      const job = await runSource(source.id);
      jobs.value = [job, ...jobs.value.filter((item) => item.id !== job.id)];
      sources.value = sources.value.map((item) =>
        item.id === source.id
          ? { ...item, lastRequestedAt: job.createdAt }
          : item,
      );
      schedule();
    },
    "已请求采集 " + source.name + "，导入程序领到后开始",
  );
}
function stop(source: ImportSource) {
  const current = activeJob(source);
  if (!current) return;
  const wasQueued = current.status === "queued";
  void act(source.id, async () => {
    const job = await stopJob(current.id);
    jobs.value = [job, ...jobs.value.filter((item) => item.id !== job.id)];
    if (job.runId) {
      runs.value = runs.value.filter((item) => item.id !== job.runId);
    }
    if (job.status === "stopped") {
      notify(wasQueued ? "已取消排队" : "已停止采集");
    } else if (job.status === "done") {
      notify("采集已完成");
      void load();
    } else if (job.status === "failed") {
      void load();
    }
    schedule();
  });
}

// —— 预览 ——
type Tab = "songs" | "reviews" | "incomplete" | "automatic" | "failures";
interface PreviewEntry {
  ticket: number;
  loading: boolean;
  data: CatalogPreview | null;
  tab: Tab;
  query: string;
  showIgnored: boolean;
}
const previews = reactive(new Map<string, PreviewEntry>());
let previewTicket = 0;
const busyRows = reactive(new Set<string>());
const rowKey = (sourceId: string, ref: string) => sourceId + "::" + ref;

function defaultTab(data: CatalogPreview): Tab {
  if (data.status === "pending" && data.songs.length) return "songs";
  if (data.reviews.length) return "reviews";
  if ((data.incomplete?.length ?? 0) > 0) return "incomplete";
  if (data.songs.length) return "songs";
  if ((data.automatic?.length ?? 0) > 0) return "automatic";
  if (data.failures.length) return "failures";
  return "songs";
}
function previewTabs(data: CatalogPreview) {
  return [
    {
      id: "songs" as const,
      label: "新歌",
      count: data.songs.length,
      alert: false,
    },
    {
      id: "reviews" as const,
      label: "需人工核对",
      count: data.reviews.length,
      alert: data.reviews.length > 0,
    },
    {
      id: "incomplete" as const,
      label: "信息不全",
      count: data.incomplete?.length ?? 0,
      alert: false,
    },
    {
      id: "automatic" as const,
      label: "已自动处理",
      count: data.automatic?.length ?? 0,
      alert: false,
    },
    {
      id: "failures" as const,
      label: "失败",
      count: data.failures.length,
      alert: false,
    },
  ];
}
async function refreshOpenPreviews(ticket?: number) {
  const open = [...previews.entries()];
  await Promise.all(
    open.map(async ([sourceId, entry]) => {
      const source = sources.value.find((item) => item.id === sourceId);
      if (!source?.latest) {
        previews.delete(sourceId);
        return;
      }
      if (entry.loading) return;
      try {
        const data = await readPreview(source.latest.id);
        if (ticket !== undefined && ticket !== request) return;
        const current = previews.get(sourceId);
        if (current?.ticket === entry.ticket) current.data = data;
      } catch {
        // 静默刷新不打断当前查看
      }
    }),
  );
}
async function togglePreview(source: ImportSource) {
  const id = source.latest?.id;
  if (!id) return;
  if (previews.has(source.id)) {
    previews.delete(source.id);
    return;
  }
  const ticket = ++previewTicket;
  previews.set(source.id, {
    ticket,
    loading: true,
    data: null,
    tab: hasPendingSongs(source) ? "songs" : "reviews",
    query: "",
    showIgnored: false,
  });
  try {
    const data = await readPreview(id);
    const current = previews.get(source.id);
    if (current?.ticket === ticket) {
      current.loading = false;
      current.data = data;
      current.tab = defaultTab(data);
    }
  } catch (cause) {
    if (previews.get(source.id)?.ticket === ticket) previews.delete(source.id);
    notify(errorMessage(cause), "error");
  }
}
const compareReview = (a: ImportReviewEntry, b: ImportReviewEntry) =>
  (a.title ?? "").localeCompare(b.title ?? "") ||
  (a.ref ?? "").localeCompare(b.ref ?? "");

function setSourceReviewCount(sourceId: string, count: number) {
  sources.value = sources.value.map((item) =>
    item.id === sourceId && item.latest
      ? { ...item, latest: { ...item.latest, reviews: Math.max(0, count) } }
      : item,
  );
}
function moveReviewLocal(
  sourceId: string,
  item: ImportReviewEntry,
  toIgnored: boolean,
) {
  const ref = item.ref;
  if (!ref) return;
  const entry = previews.get(sourceId);
  if (entry?.data) {
    const currentReviews = entry.data.reviews;
    const currentIgnored = entry.data.ignored ?? [];
    const nextReviews = toIgnored
      ? currentReviews.filter((row) => row.ref !== ref)
      : currentReviews.some((row) => row.ref === ref)
        ? currentReviews
        : [...currentReviews, { ...item, actionable: true }].sort(
            compareReview,
          );
    const nextIgnored = toIgnored
      ? currentIgnored.some((row) => row.ref === ref)
        ? currentIgnored
        : [...currentIgnored, item].sort(compareReview)
      : currentIgnored.filter((row) => row.ref !== ref);
    entry.data = {
      ...entry.data,
      reviews: nextReviews,
      ignored: nextIgnored,
    };
    setSourceReviewCount(sourceId, nextReviews.length);
    return;
  }
  const current =
    sources.value.find((source) => source.id === sourceId)?.latest?.reviews ??
    0;
  setSourceReviewCount(sourceId, current + (toIgnored ? -1 : 1));
}
function removeReviewLocal(sourceId: string, ref: string) {
  const entry = previews.get(sourceId);
  if (entry?.data) {
    const nextReviews = entry.data.reviews.filter((row) => row.ref !== ref);
    const nextIgnored = (entry.data.ignored ?? []).filter(
      (row) => row.ref !== ref,
    );
    entry.data = {
      ...entry.data,
      reviews: nextReviews,
      ignored: nextIgnored,
    };
    setSourceReviewCount(sourceId, nextReviews.length);
    return;
  }
  const current =
    sources.value.find((source) => source.id === sourceId)?.latest?.reviews ??
    0;
  setSourceReviewCount(sourceId, current - 1);
}
async function ignoreItem(source: ImportSource, item: ImportReviewEntry) {
  const ref = item.ref;
  if (!ref) return;
  const key = rowKey(source.id, ref);
  if (busyRows.has(key)) return;
  busyRows.add(key);
  try {
    await ignoreReview(source.id, ref);
    moveReviewLocal(source.id, item, true);
    notify("已忽略「" + (item.title || ref) + "」");
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    busyRows.delete(key);
  }
}
async function restoreItem(source: ImportSource, item: ImportReviewEntry) {
  const ref = item.ref;
  if (!ref) return;
  const key = rowKey(source.id, ref);
  if (busyRows.has(key)) return;
  busyRows.add(key);
  try {
    await restoreReview(source.id, ref);
    moveReviewLocal(source.id, item, false);
    notify("已恢复「" + (item.title || ref) + "」");
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    busyRows.delete(key);
  }
}
function collectReview(source: ImportSource, item: ImportReviewEntry) {
  const ref = item.ref;
  if (!ref) return;
  const artists = item.artists ?? [];
  submissions.openCreateSong({
    sourceName: source.name,
    kindLabel: importReviewLabel(item.kind),
    ref,
    title: item.title ?? "",
    artists,
    aliases: item.aliases ?? [],
    categories: item.categories ?? [],
    note: item.note ?? "",
    needArtists:
      (item.kind === "missing_artist" || item.kind === "no_vocal_version") &&
      !artists.length,
    onCreated: () => removeReviewLocal(source.id, ref),
  });
}
function reviewDetail(item: ImportReviewEntry) {
  const parts: string[] = [];
  if (item.detail) parts.push(item.detail);
  if (
    item.matches?.length &&
    !item.matches.every((ref) => item.detail?.includes(ref))
  )
    parts.push("候选：" + item.matches.join("、"));
  return parts.join(" · ");
}
const PREVIEW_LIMIT = 200;
const fold = (value: string) => value.normalize("NFKC").toLowerCase();
function visibleSongs(sourceId: string) {
  const entry = previews.get(sourceId);
  const songs = entry?.data?.songs ?? [];
  const terms = fold(entry?.query ?? "")
    .split(/\s+/u)
    .filter(Boolean);
  const matched = terms.length
    ? songs.filter((song) => {
        const words = fold(
          [song.title, ...song.artists, ...song.aliases, song.ref].join(" "),
        );
        return terms.every((term) => words.includes(term));
      })
    : songs;
  return { matched: matched.length, list: matched.slice(0, PREVIEW_LIMIT) };
}
function apply(source: ImportSource) {
  const latest = source.latest;
  if (!latest) return;
  void act(source.id, async () => {
    const result = await applyCatalog(latest.id);
    sources.value = sources.value.map((item) =>
      item.id === source.id ? { ...item, latest: result } : item,
    );
    previews.delete(source.id);
    void catalog.reload();
    notify(
      "已导入 " +
        (result.result?.created ?? 0).toLocaleString() +
        " 首" +
        (result.result?.existing
          ? "，" + result.result.existing + " 首已有"
          : ""),
    );
  });
}
function discard(source: ImportSource) {
  const latest = source.latest;
  if (!latest) return;
  void act(
    source.id,
    async () => {
      const result = await discardCatalog(latest.id);
      sources.value = sources.value.map((item) =>
        item.id === source.id ? { ...item, latest: result } : item,
      );
      previews.delete(source.id);
    },
    "已放弃这次的新歌，下次采集还会再列出来",
  );
}
const linkOf = (note?: string) => {
  const trimmed = note?.trim();
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : "";
};
</script>
<template>
  <section class="import-page" data-import-page>
    <div v-if="error && !loading" class="load-error" role="alert">
      <AtlasIcon name="alert" />
      <span>{{
        loaded
          ? "刷新失败，当前显示上次载入的内容：" + error
          : "载入失败：" + error
      }}</span>
      <button type="button" class="text-button" @click="load">重试</button>
    </div>

    <section class="card" data-importer-card>
      <header class="card-head is-compact">
        <div class="head-title">
          <h2 class="card-title">工作程序</h2>
          <span v-if="workers.length" class="muted"
            >{{ onlineCount }} 台在线 · 共 {{ workers.length }} 台</span
          >
        </div>
        <button type="button" class="btn-soft" data-add-worker @click="openAdd">
          <AtlasIcon name="plus" />添加工作程序
        </button>
      </header>
      <ul
        v-if="loading && !loaded"
        class="worker-list imp-skeleton"
        data-skeleton
        aria-busy="true"
        aria-label="工作程序正在载入"
      >
        <li
          v-for="[w1, w2] in [
            ['128px', '46%'],
            ['110px', '38%'],
          ]"
          :key="w1"
          class="sk-imp-row"
        >
          <div class="sk-imp-main">
            <div class="sk-imp-top">
              <span
                class="sk sk-round"
                style="inline-size: 8px; block-size: 8px"
              ></span>
              <span
                class="sk"
                :style="{ inlineSize: w1, blockSize: '15px' }"
              ></span>
              <span class="sk sk-tag" style="inline-size: 52px"></span>
            </div>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w2, blockSize: '12px' }"
            ></span>
          </div>
          <div class="sk-imp-ops">
            <span class="sk sk-btn" style="inline-size: 54px"></span>
          </div>
        </li>
      </ul>
      <p v-else-if="!loaded && error" class="empty">暂时无法载入</p>
      <p v-else-if="!workers.length" class="empty">还没有工作程序</p>
      <ul v-else class="worker-list">
        <li
          v-for="worker in workers"
          :key="worker.id"
          class="worker-row"
          :data-worker="worker.id"
        >
          <span class="worker-icon"><AtlasIcon name="server" /></span>
          <span class="dot" :data-state="worker.online ? 'on' : 'off'"></span>
          <span class="worker-name">{{ worker.name }}</span>
          <span class="soft-pill" :class="{ 'is-muted': !worker.online }">{{
            worker.online ? "在线" : worker.lastSeenAt ? "离线" : "未连接"
          }}</span>
          <span
            v-for="scope in worker.scopes"
            :key="scope"
            class="scope-tag"
            :data-scope="scope"
            >{{ workerScopes[scope] ?? scope }}</span
          >
          <template v-for="(part, index) in workerDetail(worker)" :key="index">
            <span v-if="index" class="dot-sep">·</span>
            <span class="muted">{{ part }}</span>
          </template>
          <button
            type="button"
            class="btn-icon-ghost"
            :aria-label="'吊销 ' + worker.name"
            title="吊销"
            :disabled="pendingIds.has(worker.id)"
            @click="revoke(worker)"
          >
            <AtlasIcon name="trash" />
          </button>
        </li>
      </ul>
    </section>

    <section class="card" data-sources-card>
      <header class="card-head">
        <div>
          <h2 class="card-title">企划曲库同步</h2>
          <p class="card-subtitle">
            按外部编号只导入尚未收录的新歌并记为已审核，已导入的不改动，已删除的不重新导入
          </p>
        </div>
      </header>
      <ul
        v-if="loading && !loaded"
        class="project-list imp-skeleton"
        data-skeleton
        aria-busy="true"
        aria-label="企划同步正在载入"
      >
        <li
          v-for="[w1, w2] in [
            ['148px', '62%'],
            ['132px', '54%'],
          ]"
          :key="w1"
          class="sk-imp-row"
        >
          <div class="sk-imp-main">
            <div class="sk-imp-top">
              <span
                class="sk"
                :style="{ inlineSize: w1, blockSize: '15px' }"
              ></span>
              <span class="sk sk-tag" style="inline-size: 56px"></span>
            </div>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w2, blockSize: '12px' }"
            ></span>
          </div>
          <div class="sk-imp-ops">
            <span class="sk sk-btn" style="inline-size: 68px"></span>
            <span class="sk sk-btn" style="inline-size: 74px"></span>
          </div>
        </li>
      </ul>
      <p v-else-if="!loaded && error" class="empty">暂时无法载入</p>
      <ul v-else class="project-list">
        <li
          v-for="source in sources"
          :key="source.id"
          class="project"
          :data-source="source.id"
        >
          <div class="proj-top">
            <div class="proj-id">
              <span
                class="dot"
                :data-state="
                  activeJob(source)
                    ? 'busy'
                    : lastJob(source)?.status === 'failed'
                      ? 'error'
                      : source.enabled
                        ? 'on'
                        : 'off'
                "
              ></span>
              <span class="proj-name">{{ source.name }}</span>
              <span v-if="activeJob(source)" class="soft-pill">{{
                activeJob(source)!.status === "queued" ? "排队中" : "采集中"
              }}</span>
              <span v-else-if="pendingCount(source)" class="pending-note"
                >待确认 {{ pendingCount(source).toLocaleString() }} 首</span
              >
            </div>
            <div class="proj-actions">
              <label class="schedule-toggle"
                >定时采集<button
                  type="button"
                  class="toggle"
                  role="switch"
                  :aria-checked="source.enabled"
                  :aria-label="source.name + ' 定时采集'"
                  :disabled="pendingIds.has(source.id)"
                  @click="change(source, { enabled: !source.enabled })"
                ></button
              ></label>
              <span class="divider-v"></span>
              <button
                v-if="activeJob(source)?.status === 'running'"
                type="button"
                class="btn-soft is-stop"
                :data-stop="source.id"
                :disabled="pendingIds.has(source.id)"
                @click="stop(source)"
              >
                <AtlasIcon name="stop" />停止采集
              </button>
              <button
                v-else-if="activeJob(source)?.status === 'queued'"
                type="button"
                class="btn-soft is-cancel-queue"
                :data-cancel-queue="source.id"
                :disabled="pendingIds.has(source.id)"
                @click="stop(source)"
              >
                <AtlasIcon name="close" />取消排队
              </button>
              <button
                v-else
                type="button"
                class="btn-soft"
                :data-collect="source.id"
                :disabled="pendingIds.has(source.id)"
                :title="
                  canCollect(source)
                    ? undefined
                    : '现在没有在线的导入程序能采集它；请求会排队，等导入程序上线后执行'
                "
                @click="collect(source)"
              >
                <AtlasIcon name="refresh" />立即采集
              </button>
            </div>
          </div>

          <div class="proj-bar">
            <div
              v-if="activeJob(source)"
              class="proj-bar-left"
              data-source-progress
            >
              <span
                v-if="activeJob(source)!.status === 'queued'"
                class="job-state"
              >
                <AtlasIcon name="clock" /><span>等导入程序领取</span>
              </span>
              <span
                v-else-if="jobProgress(activeJob(source)!)"
                class="job-state is-running"
              >
                <AtlasIcon name="refresh" /><span
                  >正在采集 ·
                  <strong
                    >{{
                      jobProgress(activeJob(source)!)!.done.toLocaleString()
                    }}
                    /
                    {{
                      jobProgress(activeJob(source)!)!.total.toLocaleString()
                    }}</strong
                  ></span
                ><span class="job-pct"
                  >{{ jobProgress(activeJob(source)!)!.percent }}%</span
                >
              </span>
              <span v-else class="job-state is-running">
                <AtlasIcon name="refresh" /><span>正在采集…</span>
              </span>
            </div>
            <div v-else class="proj-bar-left" data-source-summary>
              <template v-if="source.latest">
                <span
                  >上次采集
                  <strong>{{
                    ago(source.latest.receivedAt, now)
                  }}</strong></span
                >
                <span class="dot-sep">·</span>
                <span>目录 {{ source.latest.total.toLocaleString() }} 首</span>
                <span class="dot-sep">·</span>
                <span
                  >新歌
                  <strong>{{ source.latest.newSongs.toLocaleString() }}</strong>
                  首</span
                >
                <template v-if="source.latest.reviews">
                  <span class="dot-sep">·</span>
                  <span
                    >需人工核对
                    <strong>{{
                      source.latest.reviews.toLocaleString()
                    }}</strong></span
                  >
                </template>
                <template v-if="source.latest.failures">
                  <span class="dot-sep">·</span>
                  <span class="sub-error"
                    >失败 {{ source.latest.failures }} 处</span
                  >
                </template>
                <template v-if="source.latest.status !== 'pending'">
                  <span class="dot-sep">·</span>
                  <span>{{ statusText(source.latest) }}</span>
                </template>
              </template>
              <span v-else>还没有采集过</span>
              <span
                v-if="lastJob(source)?.status === 'failed'"
                class="sub-error"
                >上次采集失败：{{ lastJob(source)!.error }}</span
              >
            </div>
            <div class="proj-bar-right">
              <button
                v-if="
                  source.latest &&
                  (activeJob(source) ||
                    (!hasPendingSongs(source) && !hasPendingReviews(source)))
                "
                type="button"
                class="btn-soft is-small proj-summary-btn"
                :aria-expanded="previews.has(source.id)"
                :data-preview="source.id"
                @click="togglePreview(source)"
              >
                {{ previews.has(source.id) ? "收起明细" : "查看明细" }}
                <AtlasIcon
                  name="chevron"
                  :class="{ flipped: previews.has(source.id) }"
                />
              </button>
              <button
                type="button"
                class="chip-toggle"
                :aria-pressed="source.autoImport"
                :disabled="pendingIds.has(source.id)"
                title="采集没有失败时，新歌直接导入，不用等确认"
                @click="change(source, { autoImport: !source.autoImport })"
              >
                <span class="mini-check"><AtlasIcon name="check" /></span
                >自动导入
              </button>
              <select
                class="soft-select"
                aria-label="采集间隔"
                :value="source.intervalHours"
                :disabled="pendingIds.has(source.id)"
                @change="
                  change(
                    source,
                    {
                      intervalHours: Number(
                        ($event.target as HTMLSelectElement).value,
                      ),
                    },
                    () => {
                      ($event.target as HTMLSelectElement).value = String(
                        source.intervalHours,
                      );
                    },
                  )
                "
              >
                <option
                  v-for="option in intervals"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
                <option
                  v-if="
                    !intervals.some((o) => o.value === source.intervalHours)
                  "
                  :value="source.intervalHours"
                >
                  每 {{ source.intervalHours }} 小时
                </option>
              </select>
            </div>
            <div
              v-if="activeJob(source)?.status === 'running'"
              class="bar"
              :class="{ indeterminate: !jobProgress(activeJob(source)!) }"
              role="progressbar"
              :aria-label="source.name + '采集进度'"
              :aria-valuenow="jobProgress(activeJob(source)!)?.percent"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <span
                :style="
                  jobProgress(activeJob(source)!)
                    ? {
                        inlineSize:
                          jobProgress(activeJob(source)!)!.percent + '%',
                      }
                    : undefined
                "
              ></span>
            </div>
          </div>

          <div
            v-if="
              source.latest &&
              (previews.has(source.id) ||
                (!activeJob(source) &&
                  (hasPendingSongs(source) || hasPendingReviews(source))))
            "
            class="pending-box"
            :data-preview-panel="source.id"
          >
            <div
              v-if="
                !activeJob(source) &&
                (hasPendingSongs(source) || hasPendingReviews(source))
              "
              class="pending-head"
            >
              <div class="pending-summary">
                <button
                  type="button"
                  class="btn-soft is-small"
                  :aria-expanded="previews.has(source.id)"
                  :data-preview="source.id"
                  @click="togglePreview(source)"
                >
                  {{
                    previews.has(source.id)
                      ? "收起明细"
                      : hasPendingSongs(source)
                        ? "预览"
                        : "查看核对"
                  }}
                  <AtlasIcon
                    name="chevron"
                    :class="{ flipped: previews.has(source.id) }"
                  />
                </button>
                <span v-if="hasPendingSongs(source)"
                  >本次可导入
                  <strong>{{ source.latest.newSongs.toLocaleString() }}</strong>
                  首新歌<template v-if="hasPendingReviews(source)">
                    · 另有
                    <strong>{{
                      source.latest.reviews.toLocaleString()
                    }}</strong>
                    条需人工核对</template
                  ></span
                >
                <span v-else
                  >有
                  <strong>{{ source.latest.reviews.toLocaleString() }}</strong>
                  条需人工核对</span
                >
              </div>
              <div v-if="hasPendingSongs(source)" class="pending-actions">
                <button
                  type="button"
                  class="btn-ghost"
                  :data-discard="source.id"
                  :disabled="pendingIds.has(source.id)"
                  @click="discard(source)"
                >
                  放弃
                </button>
                <button
                  type="button"
                  class="btn-primary"
                  :data-apply="source.id"
                  :disabled="pendingIds.has(source.id)"
                  @click="apply(source)"
                >
                  导入这 {{ source.latest.newSongs.toLocaleString() }} 首
                </button>
              </div>
            </div>

            <template v-if="previews.get(source.id)">
              <p
                v-if="previews.get(source.id)!.loading"
                class="pending-note-line"
              >
                正在载入…
              </p>
              <template v-else-if="previews.get(source.id)!.data">
                <div class="preview-toolbar">
                  <div class="seg-tabs" role="tablist" aria-label="预览分类">
                    <button
                      v-for="tab in previewTabs(previews.get(source.id)!.data!)"
                      :key="tab.id"
                      type="button"
                      role="tab"
                      class="seg-tab"
                      :aria-selected="previews.get(source.id)!.tab === tab.id"
                      :data-preview-tab="tab.id"
                      @click="previews.get(source.id)!.tab = tab.id"
                    >
                      {{ tab.label
                      }}<span
                        class="seg-count"
                        :class="{ 'is-alert': tab.alert }"
                        >{{ tab.count.toLocaleString() }}</span
                      >
                    </button>
                  </div>
                  <label
                    v-if="previews.get(source.id)!.tab === 'songs'"
                    class="preview-search"
                    :class="{ filled: previews.get(source.id)!.query }"
                  >
                    <AtlasIcon name="search" />
                    <input
                      v-model="previews.get(source.id)!.query"
                      type="text"
                      aria-label="搜索新歌"
                      placeholder="搜索曲名、演唱者、别名或编号"
                    />
                    <button
                      v-if="previews.get(source.id)!.query"
                      type="button"
                      class="clear-btn"
                      aria-label="清空"
                      @click="previews.get(source.id)!.query = ''"
                    >
                      <AtlasIcon name="close" />
                    </button>
                  </label>
                </div>

                <template v-if="previews.get(source.id)!.tab === 'songs'">
                  <ul class="song-list">
                    <li
                      v-for="song in visibleSongs(source.id).list"
                      :key="song.ref"
                      class="song-row"
                    >
                      <div class="song-left">
                        <a
                          v-if="linkOf(song.note)"
                          :href="linkOf(song.note)"
                          target="_blank"
                          rel="noreferrer"
                          class="song-title"
                          ><span>{{ song.title }}</span
                          ><AtlasIcon name="external"
                        /></a>
                        <span v-else class="song-title">{{ song.title }}</span>
                        <span class="song-artist">{{
                          formatArtists(song.artists) || "未填写演唱者"
                        }}</span>
                      </div>
                      <span class="song-tags">
                        <span
                          v-for="path in song.categories ?? []"
                          :key="path.join(' › ')"
                          class="soft-tag"
                          >{{ path.join(" › ") }}</span
                        >
                      </span>
                    </li>
                    <li
                      v-if="!visibleSongs(source.id).list.length"
                      class="song-row muted"
                    >
                      {{
                        previews.get(source.id)!.query.trim()
                          ? "没有符合的新歌"
                          : "本次采集没有待导入的新歌"
                      }}
                    </li>
                  </ul>
                  <div class="preview-foot">
                    <span>{{
                      visibleSongs(source.id).matched
                        ? "匹配 " +
                          visibleSongs(source.id).matched.toLocaleString() +
                          " 首" +
                          (visibleSongs(source.id).matched > PREVIEW_LIMIT
                            ? "（列表最多展示前 " + PREVIEW_LIMIT + " 首）"
                            : "")
                        : previews.get(source.id)!.query.trim()
                          ? "没有符合的新歌"
                          : "共 0 首新歌"
                    }}</span>
                  </div>
                </template>

                <template
                  v-else-if="previews.get(source.id)!.tab === 'reviews'"
                >
                  <ul class="song-list">
                    <li
                      v-for="(item, index) in previews.get(source.id)!.data!
                        .reviews"
                      :key="item.ref ?? index"
                      class="song-row"
                      :data-review-ref="item.ref"
                    >
                      <div class="song-detail-stack">
                        <div class="song-left">
                          <a
                            v-if="linkOf(item.note)"
                            :href="linkOf(item.note)"
                            target="_blank"
                            rel="noreferrer"
                            class="song-title"
                            ><span>{{ item.title || item.ref }}</span
                            ><AtlasIcon name="external"
                          /></a>
                          <span v-else class="song-title">{{
                            item.title || item.ref
                          }}</span>
                          <span class="soft-tag is-warn">{{
                            importReviewLabel(item.kind)
                          }}</span>
                        </div>
                        <span v-if="reviewDetail(item)" class="song-artist">{{
                          reviewDetail(item)
                        }}</span>
                      </div>
                      <div
                        v-if="item.actionable && item.ref"
                        class="song-right"
                      >
                        <div class="row-actions">
                          <button
                            type="button"
                            class="btn-ghost is-small"
                            :data-ignore-ref="item.ref"
                            :disabled="
                              busyRows.has(rowKey(source.id, item.ref))
                            "
                            @click="ignoreItem(source, item)"
                          >
                            忽略
                          </button>
                          <button
                            type="button"
                            class="btn-soft is-small is-accent"
                            :data-collect-ref="item.ref"
                            :disabled="
                              busyRows.has(rowKey(source.id, item.ref))
                            "
                            @click="collectReview(source, item)"
                          >
                            <AtlasIcon name="plus" />收录
                          </button>
                        </div>
                      </div>
                    </li>
                    <li
                      v-if="!previews.get(source.id)!.data!.reviews.length"
                      class="song-row muted"
                    >
                      当前没有待处理的核对项
                    </li>
                  </ul>
                  <template
                    v-if="previews.get(source.id)!.data!.ignored?.length"
                  >
                    <div class="ignored-bar">
                      <span
                        >已忽略
                        {{
                          previews
                            .get(source.id)!
                            .data!.ignored!.length.toLocaleString()
                        }}
                        条</span
                      >
                      <button
                        type="button"
                        class="text-button"
                        :data-toggle-ignored="source.id"
                        @click="
                          previews.get(source.id)!.showIgnored = !previews.get(
                            source.id,
                          )!.showIgnored
                        "
                      >
                        {{
                          previews.get(source.id)!.showIgnored
                            ? "收起已忽略"
                            : "查看已忽略"
                        }}
                      </button>
                    </div>
                    <ul
                      v-if="previews.get(source.id)!.showIgnored"
                      class="ignored-list"
                      :data-ignored-list="source.id"
                    >
                      <li
                        v-for="(item, index) in previews.get(source.id)!.data!
                          .ignored"
                        :key="item.ref ?? index"
                        class="song-row"
                        :data-ignored-ref="item.ref"
                      >
                        <div class="song-detail-stack">
                          <div class="song-left">
                            <span class="song-title">{{
                              item.title || item.ref
                            }}</span>
                            <span class="soft-tag">{{
                              importReviewLabel(item.kind)
                            }}</span>
                          </div>
                          <span v-if="reviewDetail(item)" class="song-artist">{{
                            reviewDetail(item)
                          }}</span>
                        </div>
                        <div v-if="item.ref" class="song-right">
                          <button
                            type="button"
                            class="btn-soft is-small"
                            :data-restore-ref="item.ref"
                            :disabled="
                              busyRows.has(rowKey(source.id, item.ref))
                            "
                            @click="restoreItem(source, item)"
                          >
                            恢复
                          </button>
                        </div>
                      </li>
                    </ul>
                  </template>
                </template>

                <ul
                  v-else-if="previews.get(source.id)!.tab === 'incomplete'"
                  class="song-list"
                >
                  <li
                    v-for="(item, index) in previews.get(source.id)!.data!
                      .incomplete ?? []"
                    :key="item.songId ?? item.ref ?? index"
                    class="song-row"
                    :data-incomplete-ref="item.ref"
                  >
                    <div class="song-detail-stack">
                      <div class="song-left">
                        <a
                          v-if="linkOf(item.note)"
                          :href="linkOf(item.note)"
                          target="_blank"
                          rel="noreferrer"
                          class="song-title"
                          ><span>{{ item.title || item.ref }}</span
                          ><AtlasIcon name="external"
                        /></a>
                        <span v-else class="song-title">{{
                          item.title || item.ref
                        }}</span>
                        <span class="soft-tag">{{
                          importReviewLabel(item.kind)
                        }}</span>
                      </div>
                      <span v-if="reviewDetail(item)" class="song-artist">{{
                        reviewDetail(item)
                      }}</span>
                    </div>
                    <div v-if="item.songId" class="song-right">
                      <button
                        type="button"
                        class="btn-soft is-small"
                        :data-goto-song="item.songId"
                        @click="emit('openSong', item.songId)"
                      >
                        去曲库补全<AtlasIcon name="arrow-up-right" />
                      </button>
                    </div>
                  </li>
                  <li
                    v-if="!previews.get(source.id)!.data!.incomplete?.length"
                    class="song-row muted"
                  >
                    没有信息不全的歌曲
                  </li>
                </ul>

                <ul
                  v-else-if="previews.get(source.id)!.tab === 'automatic'"
                  class="song-list"
                >
                  <li
                    v-for="(item, index) in previews.get(source.id)!.data!
                      .automatic ?? []"
                    :key="item.ref ?? index"
                    class="song-row"
                  >
                    <div class="song-detail-stack">
                      <div class="song-left">
                        <a
                          v-if="linkOf(item.note)"
                          :href="linkOf(item.note)"
                          target="_blank"
                          rel="noreferrer"
                          class="song-title"
                          ><span>{{ item.title || item.ref }}</span
                          ><AtlasIcon name="external"
                        /></a>
                        <span v-else class="song-title">{{
                          item.title || item.ref
                        }}</span>
                        <span class="soft-tag">{{
                          importReviewLabel(item.kind)
                        }}</span>
                      </div>
                      <span v-if="reviewDetail(item)" class="song-artist">{{
                        reviewDetail(item)
                      }}</span>
                    </div>
                  </li>
                  <li
                    v-if="!previews.get(source.id)!.data!.automatic?.length"
                    class="song-row muted"
                  >
                    本次采集没有自动去重或合并记录
                  </li>
                </ul>

                <ul v-else class="song-list">
                  <li
                    v-for="(item, index) in previews.get(source.id)!.data!
                      .failures"
                    :key="index"
                    class="song-row"
                  >
                    <div class="song-left">
                      <span class="song-title sub-error" :title="item.reason">{{
                        item.reason
                      }}</span>
                      <span class="song-artist" :title="item.url">{{
                        item.url
                      }}</span>
                    </div>
                  </li>
                  <li
                    v-if="!previews.get(source.id)!.data!.failures.length"
                    class="song-row muted"
                  >
                    这次采集没有失败
                  </li>
                </ul>
              </template>
            </template>
          </div>
        </li>
      </ul>
    </section>

    <AppDialog
      v-model="adding"
      :title="added ? '已添加「' + added.name + '」' : '添加工作程序'"
      :form-action="added ? undefined : '#add-importer'"
      :dirty="!added && !!addName.trim()"
      :pending="addBusy"
      :protect="!!added"
      data-add-dialog
      @submit="submitAdd"
    >
      <template v-if="!added">
        <label class="dialog-field"
          >名称<input
            v-model="addName"
            name="workerName"
            maxlength="40"
            placeholder="如：服务器上的导入程序"
        /></label>
        <fieldset class="scope-field">
          <legend>它能做什么</legend>
          <label v-for="(label, scope) in workerScopes" :key="scope"
            ><input
              v-model="addScopes"
              type="checkbox"
              name="workerScopes"
              :value="scope"
            />{{ label }}</label
          >
        </fieldset>
        <p class="dialog-hint">
          工作程序凭此 API Key 执行勾选的操作。吊销后立即失效。
        </p>
      </template>
      <template v-else>
        <p class="dialog-warn">
          <AtlasIcon name="alert" />API Key 只显示这一次，关闭后无法再次查看
        </p>
        <div class="token-row">
          <code data-new-token>{{ added.token }}</code>
          <button type="button" class="btn-soft" @click="copyToken">
            <AtlasIcon name="copy" />复制
          </button>
        </div>
      </template>
      <template #actions="{ dismiss }">
        <template v-if="!added">
          <button type="button" @click="dismiss">取消</button>
          <button
            type="submit"
            :disabled="addBusy || !addName.trim() || !addScopes.length"
          >
            生成 API Key
          </button>
        </template>
        <button v-else type="submit" @click="adding = false">完成</button>
      </template>
    </AppDialog>
  </section>
</template>

<style scoped>
/* 与订阅页、状态页同一套灰白分层：画布灰、白色卡片、卡内浅灰托盘；主题色只用于主按钮、开关与少量强调 */
@layer components {
  .import-page {
    display: grid;
    gap: 16px;
    max-inline-size: 920px;
    margin-inline: auto;
    padding: 22px var(--gutter, 16px) 36px;
    font-variant-numeric: tabular-nums;
  }
  .import-page button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  .import-page :deep(svg) {
    flex: none;
  }
  .card {
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(20 23 31 / 0.03);
    overflow: hidden;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 15px 22px;
    border-block-end: 1px solid var(--line);
  }
  .card-head.is-compact {
    padding-block: 13px;
  }
  .head-title {
    display: flex;
    align-items: baseline;
    gap: 9px;
  }
  .card-title {
    margin: 0;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .card-subtitle {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 0.78rem;
  }
  .muted {
    color: var(--muted);
    font-size: 0.78rem;
  }
  .dot-sep {
    color: var(--line);
  }
  .sub-error {
    color: var(--danger);
  }
  .empty {
    margin: 0;
    padding: 22px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .load-error {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .import-page .load-error > :deep(svg) {
    color: var(--danger);
  }
  .load-error span {
    flex: 1;
  }

  /* 按钮与控件 */
  .btn-soft {
    min-block-size: 30px;
    padding: 0 11px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.78rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .btn-soft:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .btn-soft.is-small {
    min-block-size: 27px;
    padding: 0 9px;
  }
  .import-page .btn-soft :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
    color: var(--muted);
  }
  .import-page .btn-soft :deep(svg.flipped) {
    transform: rotate(180deg);
  }
  .btn-soft.is-stop {
    border-color: var(--field-line);
    color: var(--ink);
    font-weight: 500;
  }
  .import-page .btn-soft.is-stop :deep(svg) {
    inline-size: 11px;
    block-size: 11px;
    fill: currentColor;
    color: var(--accent);
  }
  .btn-soft.is-stop:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--danger) 35%, var(--line));
    background: var(--danger-soft);
    color: var(--danger);
  }
  .import-page .btn-soft.is-stop:hover:not(:disabled) :deep(svg) {
    color: var(--danger);
  }
  .btn-soft.is-cancel-queue {
    border-color: transparent;
    background: transparent;
    color: var(--muted);
  }
  .btn-soft.is-cancel-queue:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .btn-primary {
    min-block-size: 30px;
    padding: 0 13px;
    border: 0;
    border-radius: 7px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 0.78rem;
    font-weight: 600;
    white-space: nowrap;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .btn-ghost {
    min-block-size: 30px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
    font-size: 0.78rem;
    font-weight: 500;
  }
  .btn-ghost:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .btn-icon-ghost {
    inline-size: 28px;
    min-block-size: 28px;
    margin-inline-start: auto;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
  }
  .btn-icon-ghost:hover:not(:disabled) {
    background: var(--hover);
    color: var(--danger);
  }
  .import-page .btn-icon-ghost :deep(svg) {
    inline-size: 14.5px;
    block-size: 14.5px;
  }
  .dot {
    flex: none;
    inline-size: 7px;
    block-size: 7px;
    border-radius: 50%;
    background: var(--field-line, var(--line));
  }
  .dot[data-state="on"] {
    background: var(--success);
  }
  .dot[data-state="busy"] {
    background: var(--warning);
  }
  .dot[data-state="error"] {
    background: var(--danger);
  }
  .soft-pill {
    flex: none;
    padding: 1px 7px;
    border-radius: 5px;
    background: var(--hover);
    color: var(--secondary);
    font-size: 0.72rem;
    font-weight: 500;
  }
  .soft-pill.is-muted {
    background: var(--subtle);
    color: var(--muted);
  }
  .toggle {
    position: relative;
    flex: none;
    inline-size: 32px;
    block-size: 19px;
    min-block-size: 0;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: var(--field-line, var(--line));
  }
  .toggle[aria-checked="true"] {
    background: var(--accent);
  }
  .toggle::after {
    content: "";
    position: absolute;
    inset-block-start: 2px;
    inset-inline-start: 2px;
    inline-size: 15px;
    block-size: 15px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(20 23 31 / 0.18);
    transition: inset-inline-start 150ms var(--ease-out, ease);
  }
  .toggle[aria-checked="true"]::after {
    inset-inline-start: 15px;
  }
  .divider-v {
    inline-size: 1px;
    block-size: 15px;
    background: var(--line);
  }
  .chip-toggle,
  .soft-select {
    min-block-size: 26px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background-color: var(--surface);
    font-size: 0.75rem;
    font-weight: 500;
  }
  .chip-toggle {
    padding: 0 9px;
    color: var(--secondary);
  }
  .chip-toggle[aria-pressed="true"] {
    color: var(--ink);
  }
  .mini-check {
    display: inline-grid;
    place-items: center;
    inline-size: 13px;
    block-size: 13px;
    border: 1.5px solid var(--field-line, var(--line));
    border-radius: 3.5px;
    color: transparent;
  }
  .chip-toggle[aria-pressed="true"] .mini-check {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .import-page .mini-check :deep(svg) {
    inline-size: 10px;
    block-size: 10px;
  }
  /* 原生下拉框去掉系统箭头，换成细的灰色箭头 */
  .soft-select {
    inline-size: auto;
    padding: 0 24px 0 9px;
    color: var(--ink);
    appearance: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23768096' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 7px center;
  }

  /* 导入程序 */
  .worker-list,
  .project-list,
  .song-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .worker-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    padding: 12px 22px;
    font-size: var(--text-small);
  }
  .worker-row + .worker-row {
    border-block-start: 1px solid var(--line);
  }
  .worker-icon {
    display: inline-grid;
    flex: none;
    place-items: center;
    inline-size: 28px;
    block-size: 28px;
    margin-inline-end: 2px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--subtle);
    color: var(--secondary);
  }
  .import-page .worker-icon :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .worker-name {
    min-inline-size: 0;
    color: var(--ink);
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  /* 企划 */
  .project {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 18px 22px;
  }
  .project + .project {
    border-block-start: 1px solid var(--line);
  }
  .proj-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .proj-id {
    display: flex;
    align-items: center;
    gap: 9px;
    min-inline-size: 0;
  }
  .proj-name {
    min-inline-size: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: var(--text-title);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pending-note {
    color: var(--accent);
    font-size: 0.75rem;
    font-weight: 600;
  }
  .proj-actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
  }
  .schedule-toggle {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--secondary);
    font-size: 0.78rem;
  }
  .proj-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--subtle);
    font-size: 0.78rem;
  }
  .proj-bar-left {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 9px;
    min-inline-size: 0;
    order: 1;
    color: var(--muted);
  }
  .proj-bar-left strong {
    color: var(--secondary);
    font-weight: 600;
  }
  .proj-bar-right {
    display: flex;
    flex: none;
    align-items: center;
    gap: 7px;
    order: 2;
  }
  .proj-bar > .bar {
    flex: 0 0 100%;
    order: 3;
  }
  .job-state {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-inline-size: 0;
    color: var(--secondary);
    font-size: 0.78rem;
  }
  .job-state strong {
    color: var(--ink);
    font-weight: 600;
  }
  .job-pct {
    color: var(--accent);
    font-weight: 600;
  }
  .import-page .job-state :deep(svg) {
    flex: none;
    inline-size: 13.5px;
    block-size: 13.5px;
    color: var(--muted);
  }
  .import-page .job-state.is-running :deep(svg) {
    color: var(--accent);
    animation: spin 1.6s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .bar {
    block-size: 4px;
    border-radius: 999px;
    background: var(--line);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    block-size: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: inline-size 400ms var(--ease-out);
  }
  .bar.indeterminate > span {
    inline-size: 32%;
    animation: slide 1.6s var(--ease-out) infinite;
  }
  @keyframes slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(320%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .import-page .job-state.is-running :deep(svg) {
      animation: none;
    }
    .bar.indeterminate > span {
      margin-inline-start: 18%;
      animation: none;
    }
  }

  /* 待确认：决策条与预览合在一个容器里 */
  .pending-box {
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    overflow: hidden;
  }
  .pending-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    background: var(--subtle);
  }
  .pending-head:not(:last-child) {
    border-block-end: 1px solid var(--line);
  }
  .pending-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .pending-summary strong {
    color: var(--ink);
    font-weight: 600;
  }
  .pending-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pending-note-line {
    margin: 0;
    padding: 12px 14px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .preview-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 14px;
    border-block-end: 1px solid var(--line);
  }
  .seg-tabs {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--subtle);
  }
  .seg-tab {
    min-block-size: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--secondary);
    font-size: 0.78rem;
    font-weight: 500;
  }
  .seg-tab[aria-selected="true"] {
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.06);
  }
  .seg-count {
    margin-inline-start: 4px;
    color: var(--muted);
    font-size: 0.72rem;
    font-weight: 500;
  }
  .seg-tab[aria-selected="true"] .seg-count {
    color: var(--secondary);
  }
  .seg-tab .seg-count.is-alert {
    color: var(--warning);
    font-weight: 600;
  }
  .preview-search {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    inline-size: 260px;
    min-block-size: 30px;
    padding: 0 8px 0 10px;
    border: 1px solid var(--field-line, var(--line));
    border-radius: 7px;
    background: var(--subtle);
    font-size: 0.78rem;
  }
  .preview-search.filled,
  .preview-search:focus-within {
    background: var(--surface);
  }
  .import-page .preview-search > :deep(svg) {
    inline-size: 13.5px;
    block-size: 13.5px;
    color: var(--muted);
  }
  .preview-search input {
    flex: 1;
    min-inline-size: 0;
    min-block-size: 0;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    font-size: 0.78rem;
    box-shadow: none;
  }
  .clear-btn {
    inline-size: 18px;
    min-block-size: 18px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--hover);
    color: var(--muted);
  }
  .import-page .clear-btn :deep(svg) {
    inline-size: 10px;
    block-size: 10px;
  }
  .song-list {
    max-block-size: 440px;
    padding: 0 14px;
    overflow: auto;
  }
  .song-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 9px 0;
    font-size: var(--text-small);
  }
  .song-row + .song-row {
    border-block-start: 1px solid var(--line);
  }
  .song-left {
    display: flex;
    flex: 1 1 auto;
    align-items: baseline;
    gap: 0;
    min-inline-size: 0;
  }
  .song-title {
    display: block;
    flex: 0 1 auto;
    min-inline-size: 0;
    max-inline-size: 100%;
    overflow: hidden;
    color: var(--ink);
    font-weight: 500;
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-title.sub-error {
    color: var(--danger);
  }
  a.song-title {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  a.song-title > span {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  a.song-title:hover {
    color: var(--accent);
  }
  .import-page .song-title :deep(svg) {
    flex: none;
    inline-size: 11.5px;
    block-size: 11.5px;
    color: var(--muted);
  }
  .song-artist {
    flex: 0 999999 auto;
    min-inline-size: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: 0.78rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-left > .song-artist::before {
    content: "";
    display: inline-block;
    inline-size: 10px;
  }
  .song-left > .soft-tag {
    margin-inline-start: 10px;
  }
  .song-tags {
    display: flex;
    flex: none;
    align-items: center;
    gap: 5px;
  }
  .soft-tag {
    flex: none;
    padding: 1px 7px;
    border-radius: 5px;
    background: var(--subtle);
    color: var(--muted);
    font-size: 0.72rem;
  }
  .soft-tag.is-warn {
    background: color-mix(in srgb, var(--warning) 10%, var(--surface));
    color: var(--warning);
  }
  .btn-soft.is-accent {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .btn-soft.is-accent:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 14%, var(--surface));
    color: var(--accent-hover);
  }
  .import-page .btn-soft.is-accent :deep(svg) {
    color: currentColor;
  }
  .btn-ghost.is-small {
    min-block-size: 27px;
    padding: 0 8px;
    font-size: 0.76rem;
  }
  .proj-summary-btn {
    margin-inline-start: 4px;
  }
  .song-detail-stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    flex: 1;
    gap: 2px;
    min-inline-size: 0;
  }
  .song-detail-stack .song-artist {
    white-space: normal;
    overflow: visible;
    overflow-wrap: anywhere;
    text-overflow: unset;
  }
  .song-right {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }
  .row-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .ignored-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 14px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
    font-size: 0.75rem;
  }
  .ignored-list {
    margin: 0;
    padding: 0 14px;
    list-style: none;
    border-block-start: 1px solid var(--line);
    background: color-mix(in srgb, var(--subtle) 55%, var(--surface));
  }
  .ignored-list .song-title {
    color: var(--muted);
    text-decoration: line-through;
    font-weight: 400;
  }
  .preview-foot {
    padding: 8px 14px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
    color: var(--muted);
    font-size: 0.75rem;
  }

  .scope-tag {
    padding: 1px 7px;
    border: 1px solid var(--line);
    border-radius: 5px;
    color: var(--secondary);
    font-size: 0.72rem;
  }
  .scope-field {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .scope-field legend {
    margin-block-end: 6px;
    padding: 0;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .scope-field label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  /* 添加工作程序弹窗 */
  p.dialog-warn {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 12px;
    color: var(--warning);
    font-size: var(--text-small);
  }
  .dialog-warn :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .token-row {
    display: flex;
    align-items: stretch;
    gap: 8px;
  }
  .token-row code {
    flex: 1;
    min-inline-size: 0;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--subtle);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .token-row .btn-soft {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .token-row .btn-soft :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
  }

  .sk-imp-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px 14px;
    padding: 14px 20px;
    border-block-end: 1px solid var(--line);
  }
  .sk-imp-row:last-child {
    border-block-end: 0;
  }
  .sk-imp-main {
    display: grid;
    gap: 6px;
    min-inline-size: 0;
  }
  .sk-imp-top,
  .sk-imp-ops {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  @media (max-width: 720px) {
    .sk-imp-row {
      grid-template-columns: minmax(0, 1fr);
      padding: 12px 14px;
    }
    .sk-imp-ops {
      justify-content: flex-end;
    }
    .project {
      padding: 14px;
      gap: 9px;
    }
    .proj-top {
      flex-wrap: wrap;
      gap: 8px;
    }
    .proj-id {
      flex: 1 1 100%;
    }
    .proj-actions {
      inline-size: 100%;
      justify-content: space-between;
    }
    .proj-actions .divider-v {
      display: none;
    }
    .proj-bar {
      padding: 9px 10px;
      gap: 8px;
    }
    .proj-bar > .bar {
      order: 2;
    }
    .proj-bar-right {
      inline-size: 100%;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 6px;
      order: 3;
    }
    .proj-bar-right .proj-summary-btn {
      margin-inline: 0 auto;
    }
    .pending-head,
    .preview-toolbar {
      flex-wrap: wrap;
    }
    .preview-search {
      inline-size: 100%;
    }
    .song-row {
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
    }
    .song-right {
      justify-content: flex-end;
    }

    .song-tags {
      flex-wrap: wrap;
    }
  }
}
</style>
