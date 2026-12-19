<script setup lang="ts">
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  ref,
} from "vue";
import { formatArtists } from "@/domain/catalog/credits.ts";
import type { ReviewTab } from "@/domain/review/queue.ts";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import {
  ago,
  clock,
  duration,
  isFullScan,
  remain,
  runAnchor,
  runSummary,
  runTitle,
  vocalModelLabel,
} from "@/domain/status/format.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useReviewBadge } from "@/features/review/review-badge.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  readRunVideos,
  readSiteStatus,
  setUserDisabled,
} from "@/services/api/status-client.ts";
import type {
  Editor,
  RunVideo,
  SiteStatus,
  TaskRun,
  VocalWorker,
} from "@/services/api/status-client.ts";

const emit = defineEmits<{ review: [tab: ReviewTab] }>();
const account = useAccountStore(),
  reviewBadge = useReviewBadge();

const status = ref<SiteStatus | null>(null);
const error = ref("");
const loading = ref(true);
const refreshing = ref(false);
const showRefreshing = ref(false);
// 用于「多久以前」随时间更新
const now = ref(Date.now());

// 有任务在跑时刷新快一些；切走或页面不可见时停止轮询与监听
const FAST_MS = 5_000;
const SLOW_MS = 30_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let spinTimer: ReturnType<typeof setTimeout> | undefined;
let active = false;
let request = 0;

async function load() {
  const ticket = ++request;
  clearTimeout(timer);
  clearTimeout(spinTimer);
  refreshing.value = true;
  if (status.value) {
    spinTimer = setTimeout(() => {
      if (ticket === request && refreshing.value) showRefreshing.value = true;
    }, 400);
  }
  try {
    const nextStatus = await readSiteStatus();
    if (ticket !== request) return;
    status.value = nextStatus;
    error.value = "";
    if (account.canEdit) reviewBadge.set(nextStatus.catalog.reviewTotal);
  } catch (cause) {
    if (ticket === request) error.value = errorMessage(cause);
  } finally {
    if (ticket === request) {
      clearTimeout(spinTimer);
      loading.value = false;
      refreshing.value = false;
      showRefreshing.value = false;
      now.value = Date.now();
      schedule();
    }
  }
}
const queuedSubscriptions = computed(
  () => status.value?.queuedSubscriptions ?? [],
);
const activeVocalWorkers = computed(() =>
  (status.value?.vocalWorkers ?? []).filter(
    (worker) => worker.state === "running" || worker.state === "paused",
  ),
);
const vocalCounts = computed(() => {
  const c = status.value?.catalog;
  if (
    !c ||
    typeof c.vocalOn !== "number" ||
    typeof c.vocalOff !== "number" ||
    typeof c.vocalUnknown !== "number"
  )
    return null;
  return {
    on: c.vocalOn,
    off: c.vocalOff,
    unknown: c.vocalUnknown,
  };
});
const taskMeta = computed(() => {
  const parts: string[] = [];
  const running =
    (status.value?.running.length ?? 0) + activeVocalWorkers.value.length;
  const queued = queuedSubscriptions.value.length;
  if (running) parts.push(running + " 个进行中");
  if (queued) parts.push(queued + " 个排队中");
  return parts.join(" · ");
});
function schedule() {
  clearTimeout(timer);
  if (!active || document.hidden) return;
  timer = setTimeout(
    load,
    status.value?.running.length ||
      activeVocalWorkers.value.length ||
      queuedSubscriptions.value.length
      ? FAST_MS
      : SLOW_MS,
  );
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
  clearTimeout(spinTimer);
  refreshing.value = false;
  showRefreshing.value = false;
  document.removeEventListener("visibilitychange", onVisibility);
}
onActivated(() => {
  active = true;
  document.addEventListener("visibilitychange", onVisibility);
  void load();
});
onDeactivated(stopPolling);
onBeforeUnmount(stopPolling);

type Tone = "ok" | "bad" | "off";
const health = computed(() => {
  const s = status.value;
  if (!s) return [];
  const access = s.bilibili;
  const affected = access.affected;
  const names =
    affected.length <= 2
      ? affected.join("、")
      : affected[0] + "、" + affected[1] + "等 " + affected.length + " 项";
  const recovery = access.until ? remain(access.until, now.value) : "";
  return [
    {
      key: "service",
      icon: "server" as const,
      label: "服务状态",
      tone: "ok" as Tone,
      value: "运行中",
      detail: "已持续运行 " + duration(s.service.startedAt, now.value),
    },
    {
      key: "jobs",
      icon: "activity" as const,
      label: "后台调度",
      tone: (s.service.backgroundJobs ? "ok" : "off") as Tone,
      value: s.service.backgroundJobs
        ? s.running.length
          ? s.running.length + " 个任务进行中"
          : "空闲"
        : "未运行",
      detail: s.service.backgroundJobs
        ? "每 5 分钟检查一次到期任务"
        : s.service.readOnly
          ? "只读模式下不跑订阅扫描和失效检查"
          : "这个服务进程没有启动后台任务",
    },
    {
      key: "bilibili",
      icon: "wifi" as const,
      label: "B 站通道",
      tone: (access.state === "ok" ? "ok" : "bad") as Tone,
      value: access.state === "ok" ? "访问正常" : "部分受限",
      detail:
        access.state === "limited"
          ? names + "受限" + (recovery ? "，" + recovery : "")
          : "未触发限流",
    },
  ];
});

// 曲库概况分两组：左边是规模与健康，右边是审核队列（顺序与审核页的四个分类一致）；
// slot 是窄屏 3×3 九宫格里的位置
const stats = computed(() => {
  const c = status.value?.catalog;
  if (!c) return null;
  const item = (
    label: string,
    value: number,
    slot: number,
    extra: { tab?: ReviewTab; hint?: string; signed?: boolean } = {},
  ) => ({
    label,
    value,
    slot,
    text: (extra.signed && value ? "+" : "") + value.toLocaleString(),
    // 管理员才能点进审核页
    tab: extra.tab && account.profile ? extra.tab : undefined,
    hint: extra.hint,
  });
  return [
    [
      item("歌曲", c.songs, 0),
      item("资源", c.videos, 1),
      item("近 7 天", c.recent, 2, {
        signed: true,
        hint: "近 7 天新收录的资源",
      }),
      item("待复查", c.dueForCheck, 6, {
        hint: "超过复查间隔、等待失效检查的视频",
      }),
      item("不可用", c.unavailable, 7),
    ],
    [
      item("待入库", c.pending, 3, {
        tab: "pending",
        hint: "不太像卡拉 OK 的资源，确认前不在曲库里显示",
      }),
      item("待审核", c.unreviewed, 4, { tab: "unreviewed" }),
      item("被报错", c.reported, 5, { tab: "reported" }),
      item("已排除", c.excluded, 8, {
        tab: "rejected",
        hint: "管理员排除的资源不在曲库里显示，再次提交也不会重新收录",
      }),
    ],
  ];
});

// 近 24 小时的修改统计：管理员发现有人捣乱时停用账号
const switching = ref("");
async function toggleDisabled(editor: Editor) {
  const action = editor.disabled ? "恢复" : "停用";
  if (
    !editor.disabled &&
    !window.confirm(
      "停用「" + editor.username + "」？停用后不能登录，已登录的会话也会失效。",
    )
  )
    return;
  switching.value = editor.id;
  try {
    await setUserDisabled(editor.id, !editor.disabled);
    await load();
  } catch (cause) {
    window.alert(action + "失败：" + errorMessage(cause));
  } finally {
    switching.value = "";
  }
}

const kindIcon = {
  subscription: "rss",
  availability: "activity",
  submission: "plus",
  job: "server",
} as const;

const progressNumber = (value: number | boolean | undefined) =>
  typeof value === "number" ? value : 0;

function progressOf(run: TaskRun) {
  if (run.kind === "job") {
    const total = progressNumber(run.progress.total);
    return total
      ? Math.min(progressNumber(run.progress.done) / total, 1)
      : null;
  }
  if (run.kind !== "availability") return null;
  const due = progressNumber(run.progress.due);
  return due ? Math.min(progressNumber(run.progress.processed) / due, 1) : 0;
}

function vocalProgressOf(worker: VocalWorker) {
  return worker.total > 0 ? Math.min(worker.done / worker.total, 1) : null;
}

function vocalAnchor(worker: VocalWorker) {
  const ratio = vocalProgressOf(worker);
  return ratio === null ? "" : Math.floor(ratio * 100) + "%";
}

const next = computed(() => {
  const s = status.value;
  if (!s?.service.backgroundJobs) return [];
  const rows: { label: string; value: string }[] = [];
  if (s.nextSubscription)
    rows.push({
      label: "下次订阅扫描",
      value:
        "「" +
        s.nextSubscription.name +
        "」 · 约" +
        clock(s.nextSubscription.at, now.value),
    });
  if (s.availability.nextAt)
    rows.push({
      label: "下次失效检查",
      value: "约" + clock(s.availability.nextAt, now.value),
    });
  return rows;
});

// 最近动态展开后的资源列表
const expanded = reactive(
  new Map<string, { loading: boolean; videos: RunVideo[]; error: string }>(),
);
async function toggle(run: TaskRun) {
  if (expanded.has(run.id)) {
    expanded.delete(run.id);
    return;
  }
  expanded.set(run.id, { loading: true, videos: [], error: "" });
  try {
    const { videos } = await readRunVideos(run.id);
    expanded.set(run.id, { loading: false, videos, error: "" });
  } catch (cause) {
    expanded.set(run.id, {
      loading: false,
      videos: [],
      error: errorMessage(cause),
    });
  }
}
const videoLink = (video: RunVideo) =>
  "https://www.bilibili.com/video/" +
  video.bvid +
  (video.page > 1 ? "?p=" + video.page : "");
const videoTitle = (video: RunVideo) =>
  video.partTitle && video.partTitle !== video.title
    ? video.title + " · " + video.partTitle
    : video.title;
const songText = (video: RunVideo) =>
  video.songTitle
    ? video.songTitle +
      (video.songArtists?.length
        ? " – " + formatArtists(video.songArtists)
        : "")
    : "未关联歌曲";
</script>

<template>
  <section class="status-page" data-status-page>
    <div
      v-if="loading && !status"
      class="status-skeleton"
      data-skeleton
      aria-busy="true"
      aria-label="状态页正在载入"
    >
      <section class="card">
        <header class="card-head">
          <h2 class="card-title">运行状况</h2>
          <div class="head-right">
            <span class="sk" style="inline-size: 76px; block-size: 12px"></span>
          </div>
        </header>
        <ul class="health-tiles">
          <li v-for="w in ['75%', '82%', '68%']" :key="w" class="tile">
            <div class="tile-top">
              <span
                class="sk"
                style="inline-size: 68px; block-size: 13px"
              ></span>
              <span
                class="sk sk-round"
                style="inline-size: 8px; block-size: 8px"
              ></span>
            </div>
            <span class="sk" style="inline-size: 84px; block-size: 20px"></span>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w, blockSize: '12px' }"
            ></span>
          </li>
        </ul>
      </section>

      <section class="card">
        <header class="card-head"><h2 class="card-title">曲库</h2></header>
        <div class="stat-wrap">
          <div class="stat-board" data-stat-group="overview">
            <div
              v-for="(w, index) in ['52px', '58px', '44px', '48px', '38px']"
              :key="index"
              class="stat"
              :style="{ '--slot': index }"
            >
              <span
                class="sk sk-soft"
                style="inline-size: 38px; block-size: 12px"
              ></span>
              <span
                class="sk"
                :style="{ inlineSize: w, blockSize: '22px' }"
              ></span>
            </div>
          </div>
          <div class="stat-board" data-stat-group="queue">
            <div
              v-for="(w, index) in ['34px', '42px', '28px', '36px']"
              :key="index"
              class="stat"
              :style="{ '--slot': index + 5 }"
            >
              <span
                class="sk sk-soft"
                style="inline-size: 40px; block-size: 12px"
              ></span>
              <span
                class="sk"
                :style="{ inlineSize: w, blockSize: '22px' }"
              ></span>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <header class="card-head"><h2 class="card-title">后台任务</h2></header>
        <div class="sk-jobs">
          <div class="sk-job">
            <span
              class="sk sk-soft"
              style="inline-size: 82px; block-size: 12px"
            ></span>
            <span class="sk" style="inline-size: 74%; block-size: 14px"></span>
          </div>
          <div class="sk-job">
            <span
              class="sk sk-soft"
              style="inline-size: 88px; block-size: 12px"
            ></span>
            <span class="sk" style="inline-size: 62%; block-size: 14px"></span>
          </div>
        </div>
      </section>

      <section class="card">
        <header class="card-head"><h2 class="card-title">最近动态</h2></header>
        <ul class="sk-timeline">
          <li
            v-for="[w1, w2] in [
              ['52%', '36%'],
              ['44%', '48%'],
              ['58%', '32%'],
            ]"
            :key="w1"
            class="sk-tl-row"
          >
            <span
              class="sk sk-round"
              style="inline-size: 16px; block-size: 16px"
            ></span>
            <div class="sk-tl-main">
              <span
                class="sk"
                :style="{ inlineSize: w1, blockSize: '14px' }"
              ></span>
              <span
                class="sk sk-soft"
                :style="{ inlineSize: w2, blockSize: '12px' }"
              ></span>
            </div>
            <span
              class="sk sk-soft sk-tl-time"
              style="inline-size: 56px; block-size: 12px"
            ></span>
          </li>
        </ul>
      </section>
    </div>
    <div v-else-if="!status" class="card empty-state" role="alert">
      <span class="empty-icon"><AtlasIcon name="alert" /></span>
      <strong>状态载入失败</strong>
      <p>{{ error }}</p>
      <button type="button" class="soft-button" @click="load">
        <AtlasIcon name="refresh" />重试
      </button>
    </div>
    <template v-else>
      <div v-if="error" class="load-error" role="alert">
        <AtlasIcon name="alert" />
        <span>刷新失败，当前显示上次载入的内容：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>

      <section class="card">
        <header class="card-head">
          <h2 class="card-title">运行状况</h2>
          <div class="head-right">
            <span>更新于 {{ clock(status.generatedAt, now) }}</span>
            <button
              type="button"
              class="refresh-mini"
              :class="{ 'is-spinning': showRefreshing }"
              title="立即刷新"
              aria-label="立即刷新"
              :disabled="refreshing"
              @click="load"
            >
              <AtlasIcon name="refresh" />
            </button>
          </div>
        </header>
        <ul class="health-tiles">
          <li
            v-for="item in health"
            :key="item.key"
            class="tile"
            :data-health="item.key"
          >
            <div class="tile-top">
              <span class="tile-label"
                ><AtlasIcon :name="item.icon" />{{ item.label }}</span
              >
              <span class="dot" :data-tone="item.tone"></span>
            </div>
            <div class="tile-value">{{ item.value }}</div>
            <div class="tile-detail">{{ item.detail }}</div>
          </li>
        </ul>
      </section>

      <section class="card">
        <header class="card-head">
          <h2 class="card-title">曲库</h2>
        </header>
        <div class="stat-wrap">
          <div
            v-for="(group, index) in stats ?? []"
            :key="index"
            class="stat-board"
            :data-stat-group="index ? 'queue' : 'overview'"
          >
            <component
              :is="item.tab ? 'button' : 'div'"
              v-for="item in group"
              :key="item.label"
              class="stat"
              :class="{ 'is-link': item.tab }"
              :style="{ '--slot': item.slot }"
              :type="item.tab ? 'button' : undefined"
              :title="item.tab ? '在审核页查看' : item.hint"
              :data-review-link="item.tab"
              @click="item.tab && emit('review', item.tab)"
            >
              <span class="stat-top">
                <span>{{ item.label }}</span>
                <AtlasIcon
                  v-if="item.tab"
                  class="stat-arrow"
                  name="arrow-up-right"
                />
              </span>
              <span class="stat-num" :class="{ 'is-zero': !item.value }">
                {{ item.text }}
              </span>
            </component>
          </div>
        </div>
      </section>

      <section class="card" data-running>
        <header class="card-head">
          <h2 class="card-title">后台任务</h2>
          <span v-if="taskMeta" class="card-meta">{{ taskMeta }}</span>
        </header>
        <p
          v-if="
            !status.running.length &&
            !activeVocalWorkers.length &&
            !queuedSubscriptions.length
          "
          class="idle"
        >
          当前没有任务在运行
        </p>
        <div v-else class="tasks-body">
          <article
            v-for="run in status.running"
            :key="run.id"
            class="live-task"
            :data-run="run.id"
          >
            <div class="live-top">
              <span class="task-icon"
                ><AtlasIcon :name="kindIcon[run.kind]"
              /></span>
              <strong class="live-title">{{ runTitle(run) }}</strong>
              <span v-if="isFullScan(run)" class="full-scan-label"
                >完整扫描</span
              >
              <span class="live-right">
                <span class="live-anchor">{{ runAnchor(run) }}</span>
                <span class="live-time">{{ ago(run.startedAt, now) }}开始</span>
              </span>
            </div>
            <div
              class="bar"
              :class="{ indeterminate: progressOf(run) === null }"
              role="progressbar"
              :aria-label="runTitle(run) + '进度'"
              :aria-valuenow="
                progressOf(run) === null
                  ? undefined
                  : Math.round(progressOf(run)! * 100)
              "
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <span
                :style="
                  progressOf(run) === null
                    ? undefined
                    : { inlineSize: progressOf(run)! * 100 + '%' }
                "
              ></span>
            </div>
            <p class="live-summary">
              {{ runSummary(run) }}
              <template
                v-if="
                  run.kind === 'availability' && status.availability.pausedUntil
                "
              >
                ·
                <span class="warn-text"
                  >连续查不清，暂停到
                  {{ clock(status.availability.pausedUntil, now) }}</span
                >
              </template>
            </p>
          </article>
          <article
            v-for="(worker, index) in activeVocalWorkers"
            :key="
              (worker.model ?? '') +
              ':' +
              (worker.startedAt ?? '') +
              ':' +
              index
            "
            class="live-task"
            :data-vocal-run="worker.state"
            :data-vocal-model="worker.model"
          >
            <div class="live-top">
              <span class="task-icon"><AtlasIcon name="music" /></span>
              <strong class="live-title">人声检测</strong>
              <span
                v-if="vocalModelLabel(worker.model)"
                class="vocal-model-label"
                >{{ vocalModelLabel(worker.model) }}</span
              >
              <span
                v-if="vocalAnchor(worker) || worker.startedAt"
                class="live-right"
              >
                <span v-if="vocalAnchor(worker)" class="live-anchor">{{
                  vocalAnchor(worker)
                }}</span>
                <span v-if="worker.startedAt" class="live-time"
                  >{{ ago(worker.startedAt, now) }}开始</span
                >
              </span>
            </div>
            <div
              class="bar"
              :class="{
                indeterminate: vocalProgressOf(worker) === null,
                paused: worker.state === 'paused',
              }"
              role="progressbar"
              :aria-label="
                vocalModelLabel(worker.model)
                  ? '人声检测（' + vocalModelLabel(worker.model) + '）进度'
                  : '人声检测进度'
              "
              :aria-valuenow="
                vocalProgressOf(worker) === null
                  ? undefined
                  : Math.round(vocalProgressOf(worker)! * 100)
              "
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <span
                :style="
                  vocalProgressOf(worker) === null
                    ? undefined
                    : { inlineSize: vocalProgressOf(worker)! * 100 + '%' }
                "
              ></span>
            </div>
            <p class="live-summary">
              <template v-if="worker.total">
                已检测 {{ worker.done }} / {{ worker.total }} 个分 P ·
              </template>
              <span class="vocal-on">有人声 {{ worker.on }}</span> ·
              <span class="vocal-off">无人声 {{ worker.off }}</span>
              <template v-if="worker.undecided">
                ·
                <span class="vocal-uncertain"
                  >拿不准 {{ worker.undecided }}</span
                >
              </template>
              <template v-if="worker.failed">
                · <span class="vocal-fail">失败 {{ worker.failed }}</span>
              </template>
              <template v-if="worker.state === 'paused'">
                · <span class="warn-text">受限暂停，等待下一轮重试</span>
              </template>
            </p>
          </article>
          <div
            v-if="queuedSubscriptions.length"
            class="queue-line"
            data-queued-subscriptions
          >
            <span class="queue-label"><AtlasIcon name="clock" />排队中</span>
            <ol class="queue-names">
              <li
                v-for="(item, index) in queuedSubscriptions"
                :key="index + ':' + item.name"
                class="queue-pill"
                :class="{ 'is-full': item.full }"
                :data-queue-full="item.full ? 'true' : undefined"
              >
                <span class="queue-idx">{{ index + 1 }}</span
                ><span class="queue-name" :title="item.name">{{
                  item.name
                }}</span
                ><span v-if="item.full" class="queue-mode">完整</span>
              </li>
            </ol>
          </div>
        </div>
        <footer v-if="next.length || vocalCounts" class="schedule-foot">
          <div v-if="vocalCounts" class="vocal-foot" data-vocal-summary>
            <span class="vocal-foot-head">
              <AtlasIcon name="music" />
              <span class="sched-label">全站人声</span>
            </span>
            <span class="vocal-foot-counts">
              <span class="vocal-on"
                >有人声 {{ vocalCounts.on.toLocaleString() }}</span
              >
              <span class="dot-sep" aria-hidden="true">·</span>
              <span class="vocal-off"
                >无人声 {{ vocalCounts.off.toLocaleString() }}</span
              >
              <span class="dot-sep" aria-hidden="true">·</span>
              <span
                >未标注
                <span class="v-num">{{
                  vocalCounts.unknown.toLocaleString()
                }}</span></span
              >
            </span>
          </div>
          <span v-for="row in next" :key="row.label" class="sched-item">
            <AtlasIcon name="clock" />
            <span class="sched-label">{{ row.label }}</span>
            <span class="sched-value">{{ row.value }}</span>
          </span>
        </footer>
      </section>

      <section class="card" data-recent>
        <header class="card-head">
          <h2 class="card-title">最近动态</h2>
          <span class="card-meta"
            >订阅扫描、失效检查与手动添加，保留 90 天</span
          >
        </header>
        <p v-if="!status.recent.length" class="idle">还没有记录</p>
        <ul v-else class="recent-list">
          <li
            v-for="run in status.recent"
            :key="run.id"
            class="recent-row"
            :data-recent-run="run.id"
          >
            <span
              class="recent-icon"
              :class="{ 'is-failed': run.status === 'failed' }"
              ><AtlasIcon :name="kindIcon[run.kind]"
            /></span>
            <div class="recent-main">
              <div class="recent-top">
                <strong class="recent-title">{{ runTitle(run) }}</strong>
                <span
                  v-if="run.kind === 'submission' && run.label"
                  class="actor-tag"
                  >{{ run.label }}</span
                >
                <span v-if="isFullScan(run)" class="full-scan-label"
                  >完整扫描</span
                >
                <span v-if="run.status === 'failed'" class="fail-label"
                  ><AtlasIcon name="alert" />失败</span
                >
                <span v-else-if="run.status === 'stopped'" class="stopped-label"
                  >已停止</span
                >
                <span
                  class="recent-time"
                  :title="clock(run.finishedAt ?? run.startedAt, now)"
                  >{{ ago(run.finishedAt ?? run.startedAt, now) }}</span
                >
              </div>
              <div class="recent-sub">
                <span class="recent-summary">{{ runSummary(run) }}</span>
                <button
                  v-if="run.videoCount"
                  type="button"
                  class="expand-pill run-toggle"
                  :class="{ open: expanded.has(run.id) }"
                  :aria-expanded="expanded.has(run.id)"
                  @click="toggle(run)"
                >
                  {{
                    expanded.has(run.id) ? "收起" : run.videoCount + " 个资源"
                  }}
                  <AtlasIcon name="chevron" />
                </button>
              </div>
              <p
                v-if="run.error && run.status !== 'stopped'"
                class="error-line"
              >
                {{ run.error }}
              </p>
              <div v-if="expanded.get(run.id)" class="tray">
                <p v-if="expanded.get(run.id)!.loading" class="tray-note">
                  正在载入…
                </p>
                <p
                  v-else-if="expanded.get(run.id)!.error"
                  class="tray-note is-error"
                >
                  {{ expanded.get(run.id)!.error }}
                </p>
                <ul v-else class="run-videos">
                  <li
                    v-for="video in expanded.get(run.id)!.videos"
                    :key="video.id"
                    class="video-item"
                  >
                    <a
                      :href="videoLink(video)"
                      target="_blank"
                      rel="noreferrer"
                      class="video-link"
                      ><span>{{ videoTitle(video) }}</span
                      ><AtlasIcon name="external"
                    /></a>
                    <span v-if="songText(video)" class="video-song">{{
                      songText(video)
                    }}</span>
                    <span class="video-right">
                      <span v-if="video.status === 'pending'" class="tag"
                        >待入库</span
                      >
                      <span
                        v-else-if="video.status === 'unreviewed'"
                        class="tag"
                        >未审核</span
                      >
                      <span v-else-if="video.status === 'rejected'" class="tag"
                        >已排除</span
                      >
                      <span v-if="!video.available" class="tag is-warn"
                        >不可用</span
                      >
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="account.isAdmin" class="card" data-editors>
        <header class="card-head">
          <h2 class="card-title">近 24 小时修改</h2>
          <span class="card-meta"
            >普通账号改了多少条；每小时最多 200 条（受信任账号 1000
            条），超过会被拒绝</span
          >
        </header>
        <p v-if="!status.editors.length" class="idle">
          近 24 小时没有普通账号修改曲库
        </p>
        <ul v-else class="recent-list">
          <li
            v-for="editor in status.editors"
            :key="editor.id"
            class="editor-row"
            :data-editor="editor.username"
          >
            <strong class="recent-title">{{ editor.username }}</strong>
            <span class="editor-count">{{
              editor.changes.toLocaleString("zh-CN") + " 条"
            }}</span>
            <span v-if="editor.lastAt" class="recent-time">{{
              "最近 " + ago(editor.lastAt, now)
            }}</span>
            <span v-if="editor.throttledAt" class="fail-label"
              ><AtlasIcon name="alert" />{{
                "触发限流 " + ago(editor.throttledAt, now)
              }}</span
            >
            <span v-if="editor.disabled" class="actor-tag">已停用</span>
            <button
              type="button"
              class="editor-toggle"
              :data-disable-user="editor.username"
              :disabled="switching === editor.id"
              @click="toggleDisabled(editor)"
            >
              {{ editor.disabled ? "恢复" : "停用" }}
            </button>
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>

<style scoped>
/* 与订阅页同一套灰白分层：画布灰、白色卡片、卡内浅灰子卡；主题色只用于进度与少量强调 */
@layer components {
  .status-page {
    display: grid;
    gap: 18px;
    max-inline-size: 920px;
    margin-inline: auto;
    padding: 24px var(--gutter, 16px) 36px;
    font-variant-numeric: tabular-nums;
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
    align-items: baseline;
    gap: 10px;
    padding: 15px 22px;
    border-block-end: 1px solid var(--line);
  }
  .card-title {
    margin: 0;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .card-meta {
    color: var(--muted);
    font-size: 0.78rem;
  }
  .head-right {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-inline-start: auto;
    color: var(--muted);
    font-size: 0.78rem;
  }
  .refresh-mini {
    display: inline-grid;
    min-block-size: 0;
    place-items: center;
    inline-size: 26px;
    block-size: 26px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--secondary);
  }
  .refresh-mini:hover:not(:disabled) {
    background: var(--subtle);
    color: var(--ink);
  }
  .status-page .refresh-mini :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
  }
  .empty {
    margin: 0;
    padding: 40px 0;
    text-align: center;
    color: var(--muted);
  }
  .idle {
    margin: 0;
    padding: 20px 22px;
    color: var(--muted);
    font-size: var(--text-small);
  }

  /* 运行状况：三枚浅灰子卡 */
  .health-tiles {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin: 0;
    padding: 16px 22px 18px;
    list-style: none;
  }
  .tile {
    display: grid;
    gap: 5px;
    padding: 13px 15px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--subtle);
  }
  .tile-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--muted);
    font-size: 0.75rem;
  }
  .tile-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .status-page .tile-label :deep(svg) {
    inline-size: 13.5px;
    block-size: 13.5px;
    color: var(--muted);
    opacity: 0.8;
  }
  .tile-value {
    color: var(--ink);
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.3;
  }
  .tile-detail {
    color: var(--muted);
    font-size: 0.75rem;
    line-height: 1.4;
  }
  .dot {
    flex: none;
    inline-size: 7px;
    block-size: 7px;
    border-radius: 50%;
    background: var(--success);
  }
  .dot[data-tone="bad"] {
    background: var(--danger);
  }
  .dot[data-tone="off"] {
    background: var(--field-line);
  }

  /* 曲库：左边规模与健康 5 项、右边审核队列 4 项，各一条浅灰托盘，项之间用细竖线隔开 */
  .stat-wrap {
    display: grid;
    grid-template-columns: 5fr 4fr;
    gap: 12px;
    padding: 14px 22px 18px;
  }
  .stat-board {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    margin: 0;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--subtle);
  }
  .stat {
    position: relative;
    display: grid;
    gap: 4px;
    min-inline-size: 0;
    margin: 0;
    padding: 9px 11px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
  }
  .stat + .stat::before {
    position: absolute;
    inset-block: 10px;
    inset-inline-start: -1px;
    inline-size: 1px;
    background: var(--line);
    content: "";
  }
  .stat.is-link {
    cursor: pointer;
    transition:
      background 140ms var(--ease-out),
      border-color 140ms var(--ease-out);
  }
  .stat.is-link:is(:hover, :focus-visible) {
    border-color: var(--line);
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(20 23 31 / 0.04);
  }
  .stat.is-link:is(:hover, :focus-visible)::before,
  .stat.is-link:is(:hover, :focus-visible) + .stat::before {
    display: none;
  }
  .stat-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 2px;
    color: var(--muted);
    font-size: 0.72rem;
    white-space: nowrap;
  }
  .status-page .stat-arrow {
    flex: none;
    inline-size: 11.5px;
    block-size: 11.5px;
    color: var(--muted);
    opacity: 0.7;
  }
  .stat.is-link:hover .stat-arrow {
    color: var(--accent);
    opacity: 1;
  }
  .stat-num {
    margin: 0;
    color: var(--ink);
    font-size: 1.06rem;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: -0.015em;
  }
  .stat-num.is-zero {
    color: var(--muted);
    font-weight: 500;
    opacity: 0.7;
  }
  .stat.is-link:hover .stat-num:not(.is-zero) {
    color: var(--accent);
  }

  /* 后台任务：进行中的任务是浅灰子卡，右上角是进度 */
  .tasks-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 14px 22px 16px;
  }
  .live-task {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 9px;
    padding: 13px 15px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--subtle);
  }
  .live-top {
    display: flex;
    align-items: center;
    gap: 10px;
    min-inline-size: 0;
  }
  .task-icon,
  .recent-icon {
    display: inline-grid;
    flex: none;
    place-items: center;
    inline-size: 28px;
    block-size: 28px;
    border: 1px solid var(--line);
    border-radius: 7px;
    color: var(--secondary);
  }
  .task-icon {
    background: var(--surface);
  }
  .status-page :is(.task-icon, .recent-icon) :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .live-title,
  .recent-title {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 0.85rem;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .live-right {
    display: flex;
    flex: none;
    align-items: baseline;
    gap: 10px;
    margin-inline-start: auto;
    white-space: nowrap;
  }
  .live-anchor {
    flex: none;
    color: var(--ink);
    font-size: 0.8rem;
    font-weight: 600;
    white-space: nowrap;
  }
  .live-time,
  .recent-time {
    flex: none;
    color: var(--muted);
    font-size: 0.75rem;
    white-space: nowrap;
  }
  .bar {
    block-size: 5px;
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
  .bar.paused > span {
    background: var(--warning);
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
    .bar.indeterminate > span {
      margin-inline-start: 18%;
      animation: none;
    }
  }
  .live-summary {
    margin: 0;
    color: var(--secondary);
    font-size: 0.78rem;
  }
  .warn-text {
    color: var(--warning);
  }
  .vocal-on {
    color: var(--vocal-on);
    font-weight: 500;
  }
  .vocal-off {
    color: var(--vocal-off);
    font-weight: 500;
  }
  .vocal-uncertain {
    color: var(--muted);
  }
  .vocal-fail {
    color: var(--danger);
  }
  .queue-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-inline-size: 0;
    padding-inline: 2px;
    font-size: 0.78rem;
  }
  .queue-label {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 7px;
    color: var(--muted);
  }
  .status-page .queue-label :deep(svg) {
    inline-size: 13.5px;
    block-size: 13.5px;
    opacity: 0.8;
  }
  .full-scan-label,
  .vocal-model-label {
    flex: none;
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .full-scan-label {
    color: var(--accent);
  }
  .vocal-model-label {
    color: var(--secondary);
  }
  .queue-names {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .queue-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-inline-size: 100%;
    min-inline-size: 0;
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--subtle);
    color: var(--ink);
    font-size: 0.78rem;
  }
  .queue-pill.is-full {
    border-color: var(--accent-border);
  }
  .queue-idx {
    flex: none;
    color: var(--muted);
    font-size: 0.72rem;
    font-weight: 500;
  }
  .queue-name {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .queue-mode {
    flex: none;
    margin-inline-start: 2px;
    padding-inline-start: 6px;
    border-inline-start: 1px solid var(--accent-border);
    color: var(--accent);
    font-size: 0.72rem;
    font-weight: 500;
    line-height: 1.2;
    white-space: nowrap;
  }
  .schedule-foot {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 12px;
    padding: 11px 22px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
    font-size: 0.78rem;
  }
  .sched-item {
    display: flex;
    align-items: center;
    gap: 7px;
    min-inline-size: 0;
  }
  .status-page .sched-item :deep(svg) {
    flex: none;
    inline-size: 13.5px;
    block-size: 13.5px;
    color: var(--muted);
    opacity: 0.8;
  }
  .sched-label {
    flex: none;
    color: var(--muted);
  }
  .sched-value {
    overflow: hidden;
    color: var(--ink);
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vocal-foot {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    min-inline-size: 0;
  }
  .vocal-foot:not(:last-child) {
    padding-block-end: 9px;
    border-block-end: 1px solid var(--line);
  }
  .vocal-foot-head {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 7px;
  }
  .status-page .vocal-foot-head :deep(svg) {
    flex: none;
    inline-size: 13.5px;
    block-size: 13.5px;
    color: var(--muted);
    opacity: 0.8;
  }
  .vocal-foot-counts {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 6px;
    min-inline-size: 0;
    color: var(--muted);
  }
  .dot-sep {
    color: var(--muted);
    opacity: 0.7;
  }
  .v-num {
    color: var(--ink);
    font-weight: 500;
  }

  /* 最近动态 */
  .recent-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .recent-row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr);
    align-items: start;
    gap: 12px;
    padding: 14px 22px;
  }
  .recent-row + .recent-row {
    border-block-start: 1px solid var(--line);
  }
  .recent-icon {
    margin-block-start: 1px;
    background: var(--subtle);
  }
  .recent-icon.is-failed {
    color: var(--danger);
  }
  .recent-main {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
    min-inline-size: 0;
  }
  .recent-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
  }
  .recent-time {
    margin-inline-start: auto;
  }
  .editor-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 12px 22px;
    font-size: var(--text-small);
  }
  .editor-row + .editor-row {
    border-block-start: 1px solid var(--line);
  }
  .editor-count {
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }
  .editor-toggle {
    min-block-size: 28px;
    margin-inline-start: auto;
    padding: 0 12px;
    font-size: 0.78rem;
  }
  .actor-tag {
    flex: none;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--hover);
    color: var(--secondary);
    font-size: 0.72rem;
    font-weight: 500;
  }
  .fail-label {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    color: var(--danger);
    font-size: 0.75rem;
    font-weight: 600;
  }
  .stopped-label {
    flex: none;
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 500;
  }
  .status-page .fail-label :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
  }
  .recent-sub {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-block-size: 24px;
  }
  .recent-summary {
    color: var(--secondary);
    font-size: 0.78rem;
  }
  .expand-pill {
    display: inline-flex;
    min-block-size: 0;
    flex: none;
    align-items: center;
    gap: 4px;
    block-size: 24px;
    padding: 0 9px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.75rem;
    font-weight: 500;
  }
  .expand-pill:hover {
    color: var(--ink);
  }
  .expand-pill.open {
    border-color: var(--field-line);
    background: var(--hover);
    color: var(--ink);
  }
  .status-page .expand-pill :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
    transition: transform 160ms var(--ease-out);
  }
  .status-page .expand-pill.open :deep(svg) {
    transform: rotate(180deg);
  }
  .error-line {
    margin: 2px 0 0;
    padding-inline-start: 9px;
    border-inline-start: 2px solid var(--danger);
    color: var(--danger);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }
  .tray {
    margin-block-start: 4px;
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--subtle);
  }
  .tray-note {
    margin: 0;
    padding: 4px 0;
    color: var(--muted);
    font-size: 0.78rem;
  }
  .tray-note.is-error {
    color: var(--danger);
  }
  .run-videos {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .video-item {
    display: flex;
    align-items: center;
    gap: 0;
    min-inline-size: 0;
    padding: 6px 0;
    font-size: 0.78rem;
  }
  .video-item + .video-item {
    border-block-start: 1px solid var(--line);
  }
  .video-link {
    display: inline-flex;
    flex: 0 1 auto;
    align-items: center;
    gap: 5px;
    min-inline-size: 0;
    margin-inline-end: 10px;
    color: var(--ink);
    font-weight: 500;
    text-decoration: none;
  }
  .video-link span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status-page .video-link :deep(svg) {
    flex: none;
    inline-size: 12px;
    block-size: 12px;
    color: var(--muted);
    opacity: 0;
    transition: opacity 140ms var(--ease-out);
  }
  .video-link:is(:hover, :focus-visible) {
    color: var(--accent);
  }
  .status-page .video-link:is(:hover, :focus-visible) :deep(svg) {
    color: currentColor;
    opacity: 1;
  }
  .video-song {
    flex: 0 999999 auto;
    min-inline-size: 0;
    margin-inline-start: auto;
    overflow: hidden;
    color: var(--muted);
    font-size: 0.75rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .video-song::after {
    content: "";
    display: inline-block;
    inline-size: 8px;
  }
  .video-right {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    margin-inline-start: auto;
    font-size: 0.75rem;
  }
  .video-song + .video-right {
    margin-inline-start: 0;
  }
  .tag {
    flex: none;
    padding: 1px 7px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.72rem;
  }
  .tag.is-warn {
    color: var(--warning);
  }

  /* 载入失败 */
  .empty-state {
    display: grid;
    justify-items: center;
    gap: 6px;
    padding: 36px 24px 40px;
    text-align: center;
  }
  .empty-state strong {
    margin-block-start: 4px;
    font-weight: 600;
  }
  .empty-state p {
    margin: 0 0 10px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty-icon {
    display: grid;
    place-items: center;
    inline-size: 40px;
    block-size: 40px;
    border-radius: 50%;
    color: var(--danger);
    background: var(--subtle);
  }
  .status-page .empty-icon :deep(svg) {
    inline-size: 20px;
    block-size: 20px;
  }
  .soft-button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-block-size: 30px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .status-page .soft-button :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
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
  .status-page .load-error > :deep(svg) {
    flex: none;
    color: var(--danger);
  }
  .status-page .load-error span {
    flex: 1;
  }
  .refresh-mini.is-spinning :deep(svg) {
    animation: status-spin 1.1s linear infinite;
  }
  @keyframes status-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .refresh-mini.is-spinning :deep(svg) {
      animation: none;
    }
  }

  .status-skeleton {
    display: grid;
    gap: 20px;
  }
  .sk-jobs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 20px;
    padding: 14px 20px;
  }
  .sk-job {
    display: grid;
    gap: 6px;
  }
  .sk-timeline {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sk-tl-row {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 12px 20px;
    border-block-end: 1px solid var(--line);
  }
  .sk-tl-row:last-child {
    border-block-end: 0;
  }
  .sk-tl-main {
    display: grid;
    gap: 6px;
  }

  @media (max-width: 760px) {
    .live-top {
      flex-wrap: wrap;
      row-gap: 4px;
    }
    .sk-jobs {
      grid-template-columns: minmax(0, 1fr);
      padding: 12px 14px;
    }
    .sk-tl-row {
      grid-template-columns: 18px minmax(0, 1fr);
      padding: 11px 14px;
    }
    .sk-tl-time {
      display: none;
    }
    .health-tiles {
      grid-template-columns: minmax(0, 1fr);
    }
    /* 窄屏：九项排成 3×3，每项一块浅灰小卡，按 --slot 排位 */
    .stat-wrap {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .stat-board {
      display: contents;
    }
    .stat {
      order: var(--slot);
      border-color: var(--line);
      background: var(--subtle);
    }
    .stat + .stat::before {
      display: none;
    }
    .schedule-foot {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
