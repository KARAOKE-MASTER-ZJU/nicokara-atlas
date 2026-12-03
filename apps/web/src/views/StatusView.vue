<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import {
  ago,
  clock,
  duration,
  runSummary,
  runTitle,
} from "@/domain/status/format.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { errorMessage } from "@/services/api/http.ts";
import { readRunVideos, readSiteStatus } from "@/services/api/status-client.ts";
import type {
  RunVideo,
  SiteStatus,
  TaskRun,
} from "@/services/api/status-client.ts";

type ReviewTab = "unreviewed" | "reported" | "rejected";
const emit = defineEmits<{ review: [tab: ReviewTab] }>();
const account = useAccountStore();

const status = ref<SiteStatus | null>(null);
const error = ref("");
const loading = ref(true);
// 用于「多久以前」随时间更新
const now = ref(Date.now());

// 有任务在跑时刷新快一些；页面不可见时不刷新
const FAST_MS = 5_000;
const SLOW_MS = 30_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let alive = true;

async function load() {
  clearTimeout(timer);
  try {
    status.value = await readSiteStatus();
    error.value = "";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
    now.value = Date.now();
    schedule();
  }
}
function schedule() {
  clearTimeout(timer);
  if (!alive || document.hidden) return;
  timer = setTimeout(load, status.value?.running.length ? FAST_MS : SLOW_MS);
}
function onVisibility() {
  if (document.hidden) clearTimeout(timer);
  else void load();
}
onMounted(() => {
  void load();
  document.addEventListener("visibilitychange", onVisibility);
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", onVisibility);
});

type Tone = "ok" | "warn" | "bad" | "off";
const health = computed(() => {
  const s = status.value;
  if (!s) return [];
  const access = s.bilibili;
  const [low, high] = access.intervalSeconds;
  return [
    {
      key: "service",
      label: "服务",
      tone: "ok" as Tone,
      value: "正常",
      detail: "已运行 " + duration(s.service.startedAt, now.value),
    },
    {
      key: "jobs",
      label: "后台任务",
      tone: (s.service.backgroundJobs ? "ok" : "off") as Tone,
      value: s.service.backgroundJobs
        ? s.running.length
          ? s.running.length + " 个进行中"
          : "空闲"
        : "未运行",
      detail: s.service.backgroundJobs
        ? "每 5 分钟看一次有没有到期的任务"
        : s.service.readOnly
          ? "只读模式下不跑订阅扫描和失效检查"
          : "这个服务进程没有启动后台任务",
    },
    {
      key: "bilibili",
      label: "B 站访问",
      tone: (access.state === "ok"
        ? "ok"
        : access.state === "slow"
          ? "warn"
          : "bad") as Tone,
      value:
        access.state === "ok"
          ? "正常"
          : access.state === "slow"
            ? "降速中"
            : "被限流",
      detail:
        access.state === "limited" && access.until
          ? "暂停请求，约 " + clock(access.until, now.value) + " 恢复"
          : "每次请求间隔 " +
            low +
            "–" +
            high +
            " 秒" +
            (access.state === "slow" ? "，最近有请求被拒" : ""),
    },
  ];
});

const stats = computed(() => {
  const c = status.value?.catalog;
  if (!c) return [];
  return [
    { label: "歌曲", value: c.songs },
    { label: "资源", value: c.videos },
    { label: "近 7 天新增", value: c.recent },
    {
      label: "待复查",
      value: c.dueForCheck,
      hint: "超过复查间隔、等待失效检查的视频",
    },
    { label: "待审核", value: c.unreviewed, tab: "unreviewed" as ReviewTab },
    { label: "被报错", value: c.reported, tab: "reported" as ReviewTab },
    { label: "不可用", value: c.unavailable },
    {
      label: "已排除",
      value: c.excluded,
      tab: "rejected" as ReviewTab,
      hint: "管理员排除的资源不在曲库里显示，再次提交也不会重新收录",
    },
  ];
});

const kindIcon = {
  subscription: "rss",
  availability: "activity",
  submission: "plus",
} as const;

function progressOf(run: TaskRun) {
  if (run.kind !== "availability") return null;
  const due = run.progress.due ?? 0;
  return due ? Math.min((run.progress.processed ?? 0) / due, 1) : 0;
}

const next = computed(() => {
  const s = status.value;
  if (!s?.service.backgroundJobs) return [];
  const rows: { label: string; value: string }[] = [];
  if (s.nextSubscription)
    rows.push({
      label: "下一个订阅扫描",
      value:
        "「" +
        s.nextSubscription.name +
        "」 · 约 " +
        clock(s.nextSubscription.at, now.value),
    });
  if (s.availability.nextAt)
    rows.push({
      label: "下次失效检查",
      value: "约 " + clock(s.availability.nextAt, now.value),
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
</script>

<template>
  <section class="status-page" data-status-page>
    <p v-if="loading && !status" class="empty">正在载入…</p>
    <div v-else-if="!status" class="card empty-state" role="alert">
      <span class="empty-icon is-error"><AtlasIcon name="alert" /></span>
      <strong>状态载入失败</strong>
      <p>{{ error }}</p>
      <button type="button" class="btn-soft" @click="load">
        <AtlasIcon name="refresh" />重试
      </button>
    </div>
    <template v-else>
      <div v-if="error" class="load-error" role="alert">
        <AtlasIcon name="alert" />
        <span>刷新失败：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>

      <div class="card">
        <header class="card-head">
          <h2 class="card-title">运行状况</h2>
          <span class="card-count"
            >更新于 {{ clock(status.generatedAt, now) }}</span
          >
        </header>
        <ul class="health-grid">
          <li v-for="item in health" :key="item.key" :data-health="item.key">
            <span class="health-label">{{ item.label }}</span>
            <span class="health-value">
              <span class="status-dot" :data-tone="item.tone"></span
              >{{ item.value }}
            </span>
            <span class="health-detail">{{ item.detail }}</span>
          </li>
        </ul>
      </div>

      <div class="card">
        <header class="card-head">
          <h2 class="card-title">曲库</h2>
        </header>
        <dl class="stat-grid">
          <div
            v-for="item in stats"
            :key="item.label"
            class="stat"
            :title="item.hint"
          >
            <dt>{{ item.label }}</dt>
            <dd>
              <button
                v-if="item.tab && account.isAdmin"
                type="button"
                class="stat-link"
                :data-review-link="item.tab"
                @click="emit('review', item.tab)"
              >
                {{ item.value.toLocaleString() }}
              </button>
              <template v-else>{{ item.value.toLocaleString() }}</template>
            </dd>
          </div>
        </dl>
      </div>

      <div class="card" data-running>
        <header class="card-head">
          <h2 class="card-title">后台任务</h2>
        </header>
        <p v-if="!status.running.length" class="idle">当前没有任务在运行</p>
        <ul v-else class="run-list">
          <li
            v-for="run in status.running"
            :key="run.id"
            class="run-live"
            :data-run="run.id"
          >
            <div class="run-top">
              <span class="run-icon"
                ><AtlasIcon :name="kindIcon[run.kind]"
              /></span>
              <strong>{{ runTitle(run) }}</strong>
              <span class="run-time">{{ ago(run.startedAt, now) }}开始</span>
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
            <p class="run-summary">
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
          </li>
        </ul>
        <footer v-if="next.length" class="card-foot">
          <span v-for="row in next" :key="row.label" class="next-row">
            <span class="next-label">{{ row.label }}</span
            >{{ row.value }}
          </span>
        </footer>
      </div>

      <div class="card" data-recent>
        <header class="card-head">
          <h2 class="card-title">最近动态</h2>
          <span class="card-count"
            >订阅扫描、失效检查与手动添加，保留 90 天</span
          >
        </header>
        <p v-if="!status.recent.length" class="idle">还没有记录</p>
        <ul v-else class="run-list">
          <li
            v-for="run in status.recent"
            :key="run.id"
            class="run-row"
            :class="{ 'is-failed': run.status === 'failed' }"
            :data-recent-run="run.id"
          >
            <div class="run-top">
              <span class="run-icon"
                ><AtlasIcon :name="kindIcon[run.kind]"
              /></span>
              <strong>{{ runTitle(run) }}</strong>
              <span v-if="run.status === 'failed'" class="failed-tag"
                >失败</span
              >
              <span
                class="run-time"
                :title="clock(run.finishedAt ?? run.startedAt, now)"
                >{{ ago(run.finishedAt ?? run.startedAt, now) }}</span
              >
            </div>
            <p class="run-summary">{{ runSummary(run) }}</p>
            <p v-if="run.error" class="run-error">{{ run.error }}</p>
            <button
              v-if="run.videoCount"
              type="button"
              class="text-button run-toggle"
              :aria-expanded="expanded.has(run.id)"
              @click="toggle(run)"
            >
              {{
                expanded.has(run.id)
                  ? "收起"
                  : (run.kind === "availability" ? "状态变化的 " : "收录的 ") +
                    run.videoCount +
                    " 个资源"
              }}
              <AtlasIcon
                name="chevron"
                :class="{ flipped: expanded.has(run.id) }"
              />
            </button>
            <div v-if="expanded.get(run.id)" class="run-videos">
              <p v-if="expanded.get(run.id)!.loading" class="muted">
                正在载入…
              </p>
              <p v-else-if="expanded.get(run.id)!.error" class="run-error">
                {{ expanded.get(run.id)!.error }}
              </p>
              <ul v-else>
                <li
                  v-for="video in expanded.get(run.id)!.videos"
                  :key="video.id"
                >
                  <a
                    :href="videoLink(video)"
                    target="_blank"
                    rel="noreferrer"
                    class="video-title"
                    >{{ videoTitle(video) }}</a
                  >
                  <span class="video-song">{{
                    video.songTitle
                      ? "→ " +
                        video.songTitle +
                        (video.songArtist ? " / " + video.songArtist : "")
                      : "未关联歌曲"
                  }}</span>
                  <span v-if="video.review === 'unreviewed'" class="chip"
                    >未审核</span
                  >
                  <span v-else-if="video.review === 'rejected'" class="chip"
                    >已排除</span
                  >
                  <span v-if="!video.available" class="chip is-warn"
                    >不可用</span
                  >
                </li>
              </ul>
            </div>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
/* 与订阅页同一套灰白分层：画布灰、白色卡片、浅灰托盘 */
@layer components {
  .status-page {
    display: grid;
    gap: 20px;
    max-inline-size: 920px;
    margin-inline: auto;
    padding: 24px var(--gutter, 16px) 36px;
  }
  .card {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(20 23 31 / 0.03);
    overflow: hidden;
  }
  .card-head {
    display: flex;
    align-items: baseline;
    gap: 8px 16px;
    padding: 16px 22px;
    border-block-end: 1px solid var(--line);
  }
  .card-title {
    margin: 0;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .card-count {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .card-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 28px;
    padding: 12px 22px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .next-label {
    margin-inline-end: 8px;
    color: var(--muted);
  }
  .empty {
    margin: 0;
    padding: 40px 0;
    text-align: center;
    color: var(--muted);
  }
  .idle {
    margin: 0;
    padding: 22px;
    color: var(--muted);
    font-size: var(--text-small);
  }

  .health-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .health-grid li {
    display: grid;
    gap: 4px;
    padding: 16px 22px 18px;
  }
  .health-grid li + li {
    border-inline-start: 1px solid var(--line);
  }
  .health-label {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .health-value {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--ink);
    font-size: var(--text-title);
    font-weight: 600;
  }
  .health-detail {
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .status-dot {
    flex: none;
    inline-size: 8px;
    block-size: 8px;
    border-radius: 50%;
    background: var(--success);
  }
  .status-dot[data-tone="warn"] {
    background: var(--warning);
  }
  .status-dot[data-tone="bad"] {
    background: var(--danger);
  }
  .status-dot[data-tone="off"] {
    background: var(--field-line);
  }

  .stat-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 0;
  }
  .stat {
    display: grid;
    gap: 2px;
    padding: 14px 22px 16px;
  }
  .stat:nth-child(n + 5) {
    border-block-start: 1px solid var(--line);
  }
  .stat:not(:nth-child(4n + 1)) {
    border-inline-start: 1px solid var(--line);
  }
  .stat dt {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .stat dd {
    margin: 0;
    color: var(--ink);
    font-size: 1.375rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .stat-link {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    text-decoration-color: var(--line);
    text-underline-offset: 4px;
    cursor: pointer;
  }
  .stat-link:hover {
    color: var(--accent);
    text-decoration-color: currentColor;
  }

  .run-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .run-list > li {
    display: grid;
    gap: 6px;
    padding: 14px 22px;
  }
  .run-list > li + li {
    border-block-start: 1px solid var(--line);
  }
  .run-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
  }
  .run-top strong {
    min-inline-size: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .run-icon {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 26px;
    block-size: 26px;
    border-radius: 7px;
    color: var(--secondary);
    background: var(--subtle);
  }
  .status-page .run-icon :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .run-time {
    flex: none;
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .run-summary,
  .run-error {
    margin: 0;
    padding-inline-start: 34px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .run-error {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .failed-tag {
    flex: none;
    padding: 1px 7px;
    border-radius: 999px;
    color: var(--danger);
    background: var(--danger-soft);
    font-size: 0.75rem;
  }
  .warn-text {
    color: var(--warning);
  }
  .bar {
    block-size: 6px;
    margin-inline-start: 34px;
    border-radius: 999px;
    background: var(--hover);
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
    inline-size: 30%;
    animation: slide 1.4s var(--ease-out) infinite;
  }
  @keyframes slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar.indeterminate > span {
      inline-size: 100%;
      opacity: 0.35;
      animation: none;
    }
  }
  .run-toggle {
    justify-self: start;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-inline-start: 34px;
    font-size: var(--text-small);
  }
  .status-page .run-toggle :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    transition: transform 160ms var(--ease-out);
  }
  .status-page .run-toggle :deep(svg.flipped) {
    transform: rotate(180deg);
  }
  .run-videos {
    margin-inline-start: 34px;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--subtle);
    font-size: var(--text-small);
  }
  .run-videos ul {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .run-videos li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
  }
  .video-title {
    min-inline-size: 0;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .video-song,
  .muted {
    margin: 0;
    color: var(--muted);
  }
  .chip {
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.75rem;
  }
  .chip.is-warn {
    color: var(--warning);
  }

  .btn-soft {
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
  .status-page .btn-soft :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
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
  .load-error {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 8px;
    color: var(--secondary);
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: var(--text-small);
  }
  .load-error > svg {
    flex: none;
    color: var(--danger);
  }
  .load-error span {
    flex: 1;
  }

  @media (max-width: 720px) {
    .health-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .health-grid li + li {
      border-inline-start: 0;
      border-block-start: 1px solid var(--line);
    }
    .stat-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .stat:nth-child(n + 3) {
      border-block-start: 1px solid var(--line);
    }
    .stat:not(:nth-child(4n + 1)) {
      border-inline-start: 0;
    }
    .stat:nth-child(2n) {
      border-inline-start: 1px solid var(--line);
    }
  }
}
</style>
