import { bilibili } from "@/infra/bilibili/runtime.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { canReview, fail } from "@/modules/catalog/model.js";
import { readSettings, readStatus } from "@/modules/subscriptions/settings.js";
import { backgroundJobs } from "@/modules/subscriptions/service.js";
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
  status: "running" | "done" | "failed";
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
  // ok：正常；slow：最近被拒过，放慢了请求；limited：被限流，暂停到 until
  bilibili: {
    state: "ok" | "slow" | "limited";
    intervalSeconds: number[];
    until: string | null;
  };
  catalog: {
    songs: number;
    videos: number;
    recent: number;
    // 待确认：不太像卡拉 OK，确认前不显示
    pending: number;
    unreviewed: number;
    reported: number;
    unavailable: number;
    excluded: number;
    dueForCheck: number;
  };
  running: TaskRun[];
  availability: { pausedUntil: string | null; nextAt: string | null };
  nextSubscription: { name: string; at: string } | null;
  recent: TaskRun[];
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

async function collect(db: DatabaseQuery, readOnly: boolean) {
  const now = Date.now();
  const settings = await readSettings(db);
  const counts = await db.query<SiteStatus["catalog"]>(
    `SELECT
      (SELECT count(*)::int FROM songs WHERE review<>'rejected') AS songs,
      count(*) FILTER (WHERE review NOT IN ('rejected','pending'))::int AS videos,
      count(*) FILTER (WHERE review NOT IN ('rejected','pending') AND created_at > now()-interval '7 days')::int AS recent,
      count(*) FILTER (WHERE review='pending')::int AS pending,
      count(*) FILTER (WHERE review='unreviewed')::int AS unreviewed,
      (SELECT count(DISTINCT r.video_id)::int FROM reports r JOIN videos v ON v.id=r.video_id
        WHERE r.resolved_at IS NULL AND v.review<>'rejected') AS reported,
      count(*) FILTER (WHERE review NOT IN ('rejected','pending') AND NOT available)::int AS unavailable,
      count(*) FILTER (WHERE review='rejected')::int AS excluded,
      count(DISTINCT bvid) FILTER (WHERE review<>'rejected'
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
  const next = await db.query<{ name: string; due_at: string }>(
    `SELECT name,to_json(coalesce(last_run_at + interval_hours*interval '1 hour',now()))#>>'{}' AS due_at
      FROM subscriptions WHERE enabled AND running_since IS NULL
      ORDER BY last_run_at + interval_hours*interval '1 hour' NULLS FIRST,id LIMIT 1`,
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
  const policy = bilibili.policy.snapshot();
  const subscription = next.rows[0];
  return {
    generatedAt: iso(now),
    service: {
      startedAt,
      readOnly,
      backgroundJobs: backgroundJobs.enabled,
    },
    bilibili: {
      state:
        policy.cooldownUntil > now
          ? "limited"
          : policy.tier > 0
            ? "slow"
            : "ok",
      intervalSeconds: policy.intervalSeconds,
      until: policy.cooldownUntil > now ? iso(policy.cooldownUntil) : null,
    },
    catalog: counts.rows[0]!,
    running: running.rows.map(toRun),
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
  } satisfies SiteStatus;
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
  if (actor && canReview(actor)) return status;
  return {
    ...status,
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
    review: string;
    available: boolean;
    songTitle: string | null;
    songArtist: string | null;
  }>(
    `SELECT v.id,v.bvid,v.page,v.title,v.part_title AS "partTitle",v.review,v.available,
        s.title AS "songTitle",s.artist AS "songArtist"
      FROM unnest($1::text[]) WITH ORDINALITY AS l(id,n)
      JOIN videos v ON v.id=l.id LEFT JOIN songs s ON s.id=v.song_id
      ORDER BY l.n`,
    [row.video_ids],
  );
  const result = toRun(row);
  return {
    run: actor && canReview(actor) ? result : forVisitor(result),
    videos: videos.rows,
  };
}
