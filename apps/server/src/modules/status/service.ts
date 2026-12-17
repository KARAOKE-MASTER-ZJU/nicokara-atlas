import { bilibili } from "@/infra/bilibili/runtime.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { canManage, fail } from "@/modules/catalog/model.js";
import { recentlyThrottled } from "@/modules/catalog/quota.js";
import { readSettings, readStatus } from "@/modules/subscriptions/settings.js";
import { backgroundJobs, scanOrder } from "@/modules/subscriptions/service.js";
import {
  readVocalWorkers,
  type VocalWorker,
} from "@/modules/workers/service.js";
import type { RunKind, RunProgress } from "./runs.js";

const startedAt = new Date().toISOString();
// 状态页公开、会被轮询：同一份结果在这段时间内复用
const CACHE_MS = 5_000;
const RECENT_RUNS = 50;

export interface TaskRun {
  id: string;
  kind: RunKind;
  // 访客看不到手动添加的提交人
  label: string | null;
  status: "running" | "done" | "failed" | "stopped";
  progress: RunProgress;
  videoCount: number;
  // 具体错误只给管理员看
  error: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface SiteStatus {
  generatedAt: string;
  service: { startedAt: string; readOnly: boolean; backgroundJobs: boolean };
  // limited：部分接口暂停，until 是当中最晚的恢复时间
  bilibili: {
    state: "ok" | "limited";
    until: string | null;
    affected: string[];
  };
  catalog: {
    songs: number;
    videos: number;
    recent: number;
    // 待确认：不太像卡拉 OK，确认前不显示
    pending: number;
    unreviewed: number;
    reported: number;
    // 审核入口角标：待入库、待审核与被报错资源去重后的总数
    reviewTotal: number;
    unavailable: number;
    excluded: number;
    dueForCheck: number;
    vocalOn: number;
    vocalOff: number;
    vocalUnknown: number;
  };
  running: TaskRun[];
  vocalWorkers: VocalWorker[];
  queuedSubscriptions: { name: string; full: boolean }[];
  availability: { pausedUntil: string | null; nextAt: string | null };
  nextSubscription: { name: string; at: string } | null;
  recent: TaskRun[];
  // 近 24 小时普通账号的修改条数（只给管理员看），用来发现捣乱
  editors: Editor[];
}

export interface Editor {
  id: string;
  username: string;
  changes: number;
  lastAt: string | null;
  // 近 24 小时被按账号限流过（quota.ts）
  throttledAt: string | null;
  disabled: boolean;
}

type RunRow = {
  id: string;
  kind: RunKind;
  label: string;
  status: TaskRun["status"];
  progress: RunProgress;
  video_count: number;
  error: string | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
};
const runColumns = `id::text,kind,label,status,progress,
  cardinality(video_ids) AS video_count,error,
  to_json(started_at)#>>'{}' AS started_at,to_json(updated_at)#>>'{}' AS updated_at,
  to_json(finished_at)#>>'{}' AS finished_at`;
const toRun = (row: RunRow): TaskRun => ({
  id: row.id,
  kind: row.kind,
  label: row.label,
  status: row.status,
  progress: row.progress,
  videoCount: row.video_count,
  error: row.error,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  finishedAt: row.finished_at,
});

const iso = (ms: number) => new Date(ms).toISOString();

interface BilibiliFeature {
  name: string;
  paths: string[];
}

const otherFeature: BilibiliFeature = { name: "其他接口", paths: [] };
// 功能顺序也是同恢复时间时的显示顺序。
const bilibiliFeatures: BilibiliFeature[] = [
  { name: "搜索", paths: ["api.bilibili.com/x/web-interface/search/type"] },
  { name: "视频详情", paths: ["api.bilibili.com/x/web-interface/wbi/view"] },
  {
    name: "UP 主投稿列表",
    paths: ["api.bilibili.com/x/v2/medialist/resource/list"],
  },
  {
    name: "合集和收藏夹",
    paths: [
      "api.bilibili.com/x/polymer/web-space/seasons_archives_list",
      "api.bilibili.com/x/series/archives",
      "api.bilibili.com/x/series/series",
      "api.bilibili.com/x/v3/fav/resource/list",
      "api.bilibili.com/x/v3/fav/folder/info",
    ],
  },
  { name: "账号验证", paths: ["api.bilibili.com/x/web-interface/card"] },
  otherFeature,
];

function bilibiliStatus(now: number): SiteStatus["bilibili"] {
  const pauses = new Map<BilibiliFeature, number>();
  for (const [key, { pausedUntil }] of bilibili.policy.snapshots()) {
    const feature =
      bilibiliFeatures.find(({ paths }) => paths.includes(key)) ?? otherFeature;
    pauses.set(feature, Math.max(pausedUntil, pauses.get(feature) ?? 0));
  }
  const affected = bilibiliFeatures
    .map((feature) => ({ name: feature.name, until: pauses.get(feature) ?? 0 }))
    .filter(({ until }) => until > now)
    .sort((a, b) => b.until - a.until);
  const latest = affected[0]?.until;
  return {
    state: latest ? "limited" : "ok",
    until: latest ? iso(latest) : null,
    affected: affected.map(({ name }) => name),
  };
}

async function collect(db: DatabaseQuery, readOnly: boolean) {
  const now = Date.now();
  const settings = await readSettings(db);
  const counts = await db.query<SiteStatus["catalog"]>(
    `SELECT
      (SELECT count(*)::int FROM songs WHERE status<>'excluded') AS songs,
      count(*) FILTER (WHERE status NOT IN ('rejected','pending'))::int AS videos,
      count(*) FILTER (WHERE status NOT IN ('rejected','pending') AND created_at > now()-interval '7 days')::int AS recent,
      count(*) FILTER (WHERE vocal='on' AND status NOT IN ('rejected','pending'))::int AS "vocalOn",
      count(*) FILTER (WHERE vocal='off' AND status NOT IN ('rejected','pending'))::int AS "vocalOff",
      count(*) FILTER (WHERE vocal='unknown' AND status NOT IN ('rejected','pending'))::int AS "vocalUnknown",
      count(*) FILTER (WHERE status='pending')::int AS pending,
      count(*) FILTER (WHERE status='unreviewed')::int AS unreviewed,
      (SELECT count(DISTINCT r.video_id)::int FROM reports r JOIN videos v ON v.id=r.video_id
        WHERE r.resolved_at IS NULL AND v.status<>'rejected') AS reported,
      count(*) FILTER (WHERE status IN ('pending','unreviewed')
        -- 用 IN 而不是逐行 EXISTS：后者让规划器把整条统计估得很贵并启用 JIT，单次要多花半秒以上
        OR (status<>'rejected' AND id IN (
          SELECT video_id FROM reports WHERE resolved_at IS NULL
        )))::int AS "reviewTotal",
      count(*) FILTER (WHERE status NOT IN ('rejected','pending') AND NOT available)::int AS unavailable,
      count(*) FILTER (WHERE status='rejected')::int AS excluded,
      count(DISTINCT bvid) FILTER (WHERE status<>'rejected'
        AND (checked_at IS NULL OR checked_at < now()-$1::int*interval '1 hour'))::int AS "dueForCheck"
    FROM videos`,
    [settings.recheckHours],
  );
  const running = await db.query<RunRow>(
    `SELECT ${runColumns} FROM task_runs WHERE status='running' ORDER BY started_at`,
  );
  const recent = await db.query<RunRow>(
    `SELECT ${runColumns} FROM task_runs WHERE status<>'running'
      ORDER BY coalesce(finished_at,started_at) DESC LIMIT ${RECENT_RUNS}`,
  );
  const queued = await db.query<SiteStatus["queuedSubscriptions"][number]>(
    `SELECT name,queued_full AS "full" FROM subscriptions WHERE queued ORDER BY ${scanOrder}`,
  );
  const next = await db.query<{ name: string; due_at: string }>(
    `SELECT name,to_json(coalesce(due,now()))#>>'{}' AS due_at
      FROM (SELECT id,name,CASE WHEN cursor ? 'resume' THEN NULL
              ELSE last_run_at + interval_hours*interval '1 hour' END AS due
            FROM subscriptions WHERE enabled AND running_since IS NULL AND NOT queued) pending
      ORDER BY due NULLS FIRST,id LIMIT 1`,
  );
  // 后台每隔一轮才去看有没有到期的任务，实际开始时间不早于下一轮
  const nextRound = backgroundJobs.enabled ? backgroundJobs.nextRoundAt : 0;
  const notBefore = (at: number) =>
    backgroundJobs.enabled ? iso(Math.max(at, nextRound)) : null;
  const check = await readStatus(db);
  const pausedUntil =
    check.pausedUntil && Date.parse(check.pausedUntil) > now
      ? check.pausedUntil
      : null;
  const editors = await readEditors(db);
  const subscription = next.rows[0];
  return {
    generatedAt: iso(now),
    service: {
      startedAt,
      readOnly,
      backgroundJobs: backgroundJobs.enabled,
    },
    bilibili: bilibiliStatus(now),
    catalog: counts.rows[0]!,
    running: running.rows.map(toRun),
    vocalWorkers: await readVocalWorkers(db),
    queuedSubscriptions: queued.rows,
    availability: {
      pausedUntil,
      nextAt: check.runningSince
        ? null
        : notBefore(
            check.lastFinishedAt
              ? Date.parse(check.lastFinishedAt) +
                  settings.checkIntervalHours * 3600_000
              : now,
          ),
    },
    nextSubscription:
      subscription && backgroundJobs.enabled
        ? {
            name: subscription.name,
            at: notBefore(Date.parse(subscription.due_at))!,
          }
        : null,
    recent: recent.rows.map(toRun),
    editors,
  } satisfies SiteStatus;
}

/** 近 24 小时改过曲库、或被限流过的普通账号，改得多的在前 */
async function readEditors(db: DatabaseQuery): Promise<Editor[]> {
  const throttled = recentlyThrottled();
  const rows = await db.query<{
    id: string;
    username: string;
    changes: number;
    last_at: string | null;
    disabled: boolean;
  }>(
    `WITH edits AS (
       SELECT substr(actor,6) AS id,count(*)::int AS changes,max(at) AS last_at
         FROM audit_log WHERE at > now()-interval '24 hours' AND actor LIKE 'user:%'
         GROUP BY actor
     )
     SELECT p.id::text,p.username,coalesce(e.changes,0) AS changes,
       to_json(e.last_at)#>>'{}' AS last_at,p.disabled
       FROM profiles p LEFT JOIN edits e ON e.id=p.id::text
       WHERE (e.id IS NOT NULL OR p.id::text=ANY($1)) AND p.role<>'admin'
       ORDER BY changes DESC,p.username LIMIT 30`,
    [[...throttled.keys()].map((key) => key.slice(5))],
  );
  return rows.rows.map((row) => {
    const at = throttled.get("user:" + row.id);
    return {
      id: row.id,
      username: row.username,
      changes: row.changes,
      lastAt: row.last_at,
      throttledAt: at ? iso(at) : null,
      disabled: row.disabled,
    };
  });
}

let cached: { at: number; value: Promise<SiteStatus> } | null = null;

/** 只给访客看的部分：去掉提交人和错误原文 */
function forVisitor(run: TaskRun): TaskRun {
  return {
    ...run,
    label: run.kind === "submission" ? null : run.label,
    error: run.error ? "" : null,
  };
}

/**
 * 网站当前状态（公开）：服务、B 站访问、曲库概况、后台任务与最近动态
 * @param actor 当前账号；管理员能看到错误原文与提交人
 */
export async function readSiteStatus(
  db: DatabaseQuery,
  actor: Actor | null,
  readOnly: boolean,
): Promise<SiteStatus> {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const value = collect(db, readOnly);
    cached = { at: Date.now(), value };
    value.catch(() => {
      if (cached?.value === value) cached = null;
    });
  }
  const status = await cached.value;
  if (actor && canManage(actor)) return status;
  return {
    ...status,
    editors: [],
    running: status.running.map(forVisitor),
    recent: status.recent.map(forVisitor),
  };
}

/** 清掉缓存：曲库有写入后（http/api.ts），以及测试里 */
export function forgetSiteStatus() {
  cached = null;
}

/**
 * 一条运行记录涉及的资源（收录的、或失效检查里状态变了的）
 */
export async function readRunVideos(
  db: DatabaseQuery,
  id: string,
  actor: Actor | null,
) {
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这条记录");
  const run = await db.query<RunRow & { video_ids: string[] }>(
    `SELECT ${runColumns},video_ids FROM task_runs WHERE id=$1::bigint`,
    [id],
  );
  const row = run.rows[0];
  if (!row) throw fail(404, "没有这条记录");
  const videos = await db.query<{
    id: string;
    bvid: string;
    page: number;
    title: string;
    partTitle: string;
    status: string;
    available: boolean;
    songTitle: string | null;
    songArtists: string[] | null;
  }>(
    `SELECT v.id,v.bvid,v.page,v.title,v.part_title AS "partTitle",v.status,v.available,
        s.title AS "songTitle",s.artists AS "songArtists"
      FROM unnest($1::text[]) WITH ORDINALITY AS l(id,n)
      JOIN videos v ON v.id=l.id LEFT JOIN songs s ON s.id=v.song_id
      ORDER BY l.n`,
    [row.video_ids],
  );
  const result = toRun(row);
  return {
    run: actor && canManage(actor) ? result : forVisitor(result),
    videos: videos.rows,
  };
}
