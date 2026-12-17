import type { Pool } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import {
  collectVideos,
  type Availability,
  type SubmissionReaders,
} from "@/modules/submissions/service.js";
import {
  emptyStatus,
  readSettings,
  readStatus,
  writeStatus,
} from "./settings.js";
import type { AvailabilityStatus } from "./settings.js";
import { finishRun, startRun, updateRun } from "@/modules/status/runs.js";

// 失效检查写入时的操作者
const checker: Actor = { id: "checker", username: "失效检查", kind: "system" };
// 连续这么多个视频查不清就暂停
const PAUSE_AFTER_UNKNOWN = 5;
const PAUSE_MINUTES = 10;
// 查不清的视频过多久再试（小时）
const RETRY_UNKNOWN_HOURS = 6;
// 每轮最多查的视频数；没查完的下一轮接着查
const VIDEOS_PER_ROUND = 200;

export type VideoState = {
  id: string;
  cid: string;
  page: number;
  available: boolean;
};

/**
 * 按 cid 确认每个分 P：位置或可用状态有变化时更新资源并记入操作日志，
 * 并记下失效原因与检查时间；查不清时什么都不改
 * @returns 可用状态发生变化的分 P
 */
export async function applyAvailability(
  pool: Pool,
  rows: readonly VideoState[],
  state: Availability,
  actor: Actor,
) {
  const changed: string[] = [];
  if (state.status === "unknown" || state.status === "limited") return changed;
  const pages =
    state.status === "ok"
      ? new Map(state.pages.map(({ cid, page }) => [cid, page]))
      : null;
  for (const row of rows) {
    const page = pages?.get(Number(row.cid));
    const available = page !== undefined;
    const moved = page !== undefined && page !== row.page;
    const reason =
      state.status === "gone"
        ? state.reason
        : available
          ? null
          : "分 P 已不存在";
    if (moved || available !== row.available) {
      await applyChanges(
        pool,
        [
          {
            type: "video.update",
            id: row.id,
            data: moved ? { available, page } : { available },
          },
        ],
        actor,
        { collected: true },
      );
      if (available !== row.available) changed.push(row.id);
    }
    await pool.query(
      "UPDATE videos SET unavailable_reason=$2,checked_at=now() WHERE id=$1",
      [row.id, reason],
    );
  }
  return changed;
}

/**
 * 库里缺的分 P 交给收录流水线补齐。失效检查读到的是完整分 P 列表，缺哪个一清二楚；
 * 分 P 标题、时长这些收录要用的信息没有，所以照常读一次视频详情。
 * @returns 新获取的资源 id 和新收录的数量；被限流时返回 null，这一轮停下、什么都不改
 */
async function collectAdded(
  pool: Pool,
  readers: SubmissionReaders,
  bvid: string,
  rows: readonly VideoState[],
  state: Availability,
  signal?: AbortSignal,
) {
  const empty = { ids: [], reviewing: 0 };
  if (state.status !== "ok") return empty;
  const known = new Set(rows.map((row) => Number(row.cid)));
  if (state.pages.every((part) => known.has(Number(part.cid)))) return empty;
  const { results, reviewing, rejection } = await collectVideos(
    pool,
    [{ line: bvid, id: bvid, page: null }],
    {
      stopOnRejection: true,
      actor: checker,
      readers,
      source: "availability",
      signal,
    },
  );
  if (rejection) return null;
  const ids = results.flatMap((part) =>
    part.status === "created" ? [part.id] : [],
  );
  return { ids, reviewing };
}

/**
 * 订阅列表里出现的视频还公开可见：库里它可用的分 P 都算刚确认过
 * （不确认分 P 级别；不可用的不因为出现在列表里就改，留给到期复查）
 */
export async function confirmListed(pool: Pool, bvids: readonly string[]) {
  if (!bvids.length) return;
  await pool.query(
    "UPDATE videos SET checked_at=now() WHERE bvid=ANY($1) AND available",
    [bvids],
  );
}

/**
 * 来源列表里显示失效的资源：清掉检查时间，下一轮失效检查最先查它（按 checked_at NULLS FIRST）。
 * 列表上的失效标记不如详情可靠，是否失效仍由失效检查读详情判定；已不可用和已排除的不动。
 */
export async function recheckSoon(pool: Pool, bvids: readonly string[]) {
  if (!bvids.length) return;
  await pool.query(
    `UPDATE videos SET checked_at=NULL
      WHERE bvid=ANY($1) AND available AND status<>'rejected' AND checked_at IS NOT NULL`,
    [bvids],
  );
}

// 本进程里同一时间只跑一次检查（后台循环与手动触发共用）
let active = false;
export const availabilityRunning = () => active;

/**
 * 失效检查：到了运行间隔（或手动触发）就开始一次检查，把超过复查间隔没确认过的资源
 * 按 BV 号逐个查完。请求经过共享的 B 站风控策略控制速度；每轮最多查一批，没查完的
 * 下一轮接着查；连续查不清就暂停一会儿再继续
 * @param force 不等运行间隔，立即开始一次检查
 * @returns 本轮是否运行，以及当前状态
 */
export async function runAvailability(
  pool: Pool,
  readers: SubmissionReaders,
  {
    force = false,
    signal,
    now = Date.now,
  }: { force?: boolean; signal?: AbortSignal; now?: () => number } = {},
): Promise<{ ran: boolean; status: AvailabilityStatus }> {
  if (active) return { ran: false, status: await readStatus(pool) };
  active = true;
  try {
    return await sweep(pool, readers, { force, signal, now });
  } finally {
    active = false;
  }
}

async function sweep(
  pool: Pool,
  readers: SubmissionReaders,
  {
    force,
    signal,
    now,
  }: { force: boolean; signal?: AbortSignal; now: () => number },
): Promise<{ ran: boolean; status: AvailabilityStatus }> {
  const settings = await readSettings(pool);
  let status = await readStatus(pool);
  const started = now();
  if (status.pausedUntil && Date.parse(status.pausedUntil) > started)
    return { ran: false, status };
  if (!status.runningSince) {
    const due =
      force ||
      !status.lastFinishedAt ||
      Date.parse(status.lastFinishedAt) +
        settings.checkIntervalHours * 3600_000 <=
        started;
    if (!due) return { ran: false, status };
    const dueVideos = await pool.query<{ count: number }>(
      `SELECT count(DISTINCT bvid)::int AS count FROM videos WHERE status<>'rejected'
        AND (checked_at IS NULL OR checked_at < now()-$1::int*interval '1 hour')`,
      [settings.recheckHours],
    );
    status = {
      ...emptyStatus,
      reviewing: 0,
      lastFinishedAt: status.lastFinishedAt,
      runningSince: new Date(started).toISOString(),
      due: dueVideos.rows[0]!.count,
    };
  }
  status = { ...status, pausedUntil: null };
  status.runId ??= await startRun(pool, "availability", "失效检查");
  const runId = status.runId;
  const progress = () => ({
    due: Math.max(status.due, status.processed),
    processed: status.processed,
    checked: status.checked,
    changed: status.changed,
    unknown: status.unknown,
    created: status.created,
    ...(status.reviewing !== undefined ? { reviewing: status.reviewing } : {}),
  });

  let unknownInRow = 0;
  for (let round = 0; round < VIDEOS_PER_ROUND; round++) {
    const next = await pool.query<{ bvid: string }>(
      `SELECT bvid FROM videos WHERE status<>'rejected'
        AND (checked_at IS NULL OR checked_at < now()-$1::int*interval '1 hour')
        ORDER BY checked_at NULLS FIRST,id LIMIT 1`,
      [settings.recheckHours],
    );
    const bvid = next.rows[0]?.bvid;
    if (!bvid) {
      status = {
        ...status,
        runningSince: null,
        lastFinishedAt: new Date(now()).toISOString(),
        runId: null,
      };
      await writeStatus(pool, status);
      await finishRun(pool, runId, progress());
      return { ran: true, status };
    }
    // 同一个视频的分 P 一次请求就能确认，不论各自是否到期
    // 排除过的分 P 照样读出来：它不算缺，免得每轮为它多读一次视频详情
    const all = await pool.query<VideoState & { status: string }>(
      "SELECT id,cid,page,available,status FROM videos WHERE bvid=$1",
      [bvid],
    );
    const rows = all.rows.filter((row) => row.status !== "rejected");
    const state = await readers.availability(bvid, signal);
    if (state.status === "limited") break;
    if (state.status === "unknown") {
      status = {
        ...status,
        unknown: status.unknown + 1,
        processed: status.processed + 1,
      };
      await updateRun(pool, runId, progress());
      // 过一段时间再试，不在这次检查里反复卡住
      await pool.query(
        `UPDATE videos SET checked_at=now()-greatest($2::int-$3::int,0)*interval '1 hour'
          WHERE bvid=$1`,
        [bvid, settings.recheckHours, RETRY_UNKNOWN_HOURS],
      );
      if (++unknownInRow >= PAUSE_AFTER_UNKNOWN) {
        status = {
          ...status,
          pausedUntil: new Date(now() + PAUSE_MINUTES * 60_000).toISOString(),
        };
        await writeStatus(pool, status);
        return { ran: true, status };
      }
      continue;
    }
    unknownInRow = 0;
    // 作者加了分 P：这次读到的分 P 列表本来就有，顺手把库里缺的收进来。
    // 受限时这一轮就停下，checked_at 不动，下一轮接着查。
    const added = await collectAdded(
      pool,
      readers,
      bvid,
      all.rows,
      state,
      signal,
    );
    if (added === null) break;
    const changed = await applyAvailability(pool, rows, state, checker);
    status = {
      ...status,
      checked: status.checked + rows.length,
      changed: status.changed + changed.length,
      created: status.created + added.ids.length,
      ...(status.reviewing !== undefined
        ? { reviewing: status.reviewing + added.reviewing }
        : {}),
      processed: status.processed + 1,
    };
    await updateRun(pool, runId, progress(), [...changed, ...added.ids]);
  }
  await writeStatus(pool, status);
  return { ran: true, status };
}
