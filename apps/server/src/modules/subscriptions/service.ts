import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import { isBilibiliRejection } from "@atlas/bilibili";
import type { Actor } from "@/modules/accounts/model.js";
import {
  canManage,
  checkId,
  fail,
  isRecord,
  newId,
} from "@/modules/catalog/model.js";
import { parseSubmission } from "@/modules/submissions/links.js";
import { collectVideos } from "@/modules/submissions/service.js";
import type {
  PartResult,
  SubmissionReaders,
} from "@/modules/submissions/service.js";
import {
  applyAvailability,
  availabilityRunning,
  confirmListed,
  runAvailability,
} from "./availability.js";
import type { VideoState } from "./availability.js";
import { readSettings } from "./settings.js";
import {
  deleteRun,
  finishRun,
  startRun,
  updateRun,
} from "@/modules/status/runs.js";
import { expireStaleJobs } from "@/modules/workers/service.js";
import { requestDueCollections } from "@/modules/importer/service.js";

export type SubscriptionKind =
  | "uploader"
  | "season"
  | "series"
  | "favorite"
  // 一个持续追加分 P 的视频
  | "video";

export interface ScanResult {
  // 列表里读到的视频数
  found: number;
  // 新收录的分 P 数
  created: number;
  // 已在库里的视频数（含被排除的）
  known: number;
  // 读取详情或写入失败的视频数
  failed: number;
}

export interface Subscription {
  readonly id: string;
  readonly kind: SubscriptionKind;
  readonly target: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly intervalHours: number;
  readonly running: boolean;
  readonly lastStopped: boolean;
  readonly lastRunAt: string | null;
  readonly lastResult: ScanResult | null;
  readonly lastError: string | null;
}

// 后台任务写入时的操作者；不能审核，收录的都是未审核
const scanner: Actor = { id: "subscription", username: "订阅", kind: "system" };

// 最新在前的来源：第一次完整扫描后，只读到没有新视频的那一页为止
const newestFirst = new Set<SubscriptionKind>(["uploader", "favorite"]);
// 完整扫描最多读的页数（每页 20–30 个视频）；平时的增量扫描最多读的页数
const FULL_SCAN_PAGES = 200;
const LATER_SCAN_PAGES = 10;
// 扫描最长占用时间，超过后认为进程中断，可以重新开始
const STALE_RUN = "1 hour";

const columns = `id,kind,target,name,enabled,interval_hours,
  running_since IS NOT NULL AND running_since > now()-interval '${STALE_RUN}' AS running,
  to_json(last_run_at)#>>'{}' AS last_run_at,last_result,last_error,last_stopped,cursor`;

type Row = {
  id: string;
  kind: SubscriptionKind;
  target: string;
  name: string;
  enabled: boolean;
  interval_hours: number;
  running: boolean;
  last_stopped: boolean;
  last_run_at: string | null;
  last_result: ScanResult | null;
  last_error: string | null;
  // complete：第一次完整扫描已完成；sinceFull：距上次完整扫描的扫描次数
  cursor: {
    complete?: boolean;
    sinceFull?: number;
    // 受限时保存当前页的入口；页内已经写入的视频下轮会按 BV 号跳过。
    resume?: { page: number; after?: string };
  };
};

const toSubscription = (row: Row): Subscription => ({
  id: row.id,
  kind: row.kind,
  target: row.target,
  name: row.name,
  enabled: row.enabled,
  intervalHours: row.interval_hours,
  running: row.running,
  lastStopped: row.last_stopped,
  lastRunAt: row.last_run_at,
  lastResult: row.last_result,
  lastError: row.last_error,
});

function requireAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以管理订阅", "REVIEW_FORBIDDEN");
}

const kindNames: Record<SubscriptionKind, string> = {
  uploader: "UP 主",
  season: "合集",
  series: "列表",
  favorite: "收藏夹",
  video: "视频",
};

export async function listSubscriptions(pool: Pool, actor: Actor) {
  requireAdmin(actor);
  const result = await pool.query<Row>(
    `SELECT ${columns} FROM subscriptions ORDER BY created_at,id`,
  );
  return result.rows.map(toSubscription);
}

/**
 * 新建订阅
 * @param input { link, name?, intervalHours? }
 * @param readers 未填写名称时读取视频标题或来源名称
 */
export async function createSubscription(
  pool: Pool,
  input: unknown,
  actor: Actor,
  readers?: SubmissionReaders,
) {
  requireAdmin(actor);
  if (!isRecord(input) || typeof input.link !== "string")
    throw fail(400, "请粘贴 UP 主、合集、列表、收藏夹或视频链接");
  const parsed = parseSubmission(input.link);
  const target =
    parsed.kind === "video"
      ? { kind: "video" as const, input: parsed.id }
      : parsed;
  const fields = parseFields(input);
  let name = fields.name;
  if (!name && readers) {
    try {
      const title =
        target.kind === "video"
          ? (await readers.video(target.input)).title
          : await readers.sourceTitle?.(target.kind, target.input);
      name = title?.trim().slice(0, 100) || undefined;
    } catch {
      // 来源名称暂时读不到时，仍用类型和编号创建订阅。
    }
  }
  const id = newId("u");
  try {
    await pool.query(
      `INSERT INTO subscriptions(id,kind,target,name,interval_hours)
        VALUES($1,$2,$3,$4,$5)`,
      [
        id,
        target.kind,
        target.input,
        name ?? kindNames[target.kind] + " " + shortTarget(target.input),
        fields.intervalHours ?? 24,
      ],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw fail(409, "已经订阅过这个来源", "SUBSCRIPTION_EXISTS");
    throw error;
  }
  return (await readSubscription(pool, id))!;
}

const shortTarget = (input: string) => {
  const digits = input.match(/\d{3,}/g);
  return digits ? digits.join("/") : input.slice(0, 40);
};

function parseFields(input: Record<string, unknown>) {
  const fields: {
    name?: string;
    enabled?: boolean;
    intervalHours?: number;
  } = {};
  if (input.name !== undefined) {
    if (typeof input.name !== "string" || input.name.trim().length > 100)
      throw fail(400, "名称最多 100 字");
    if (input.name.trim()) fields.name = input.name.trim();
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw fail(400, "启用状态不正确");
    fields.enabled = input.enabled;
  }
  if (input.intervalHours !== undefined) {
    const value = input.intervalHours;
    if (
      !Number.isInteger(value) ||
      (value as number) < 1 ||
      (value as number) > 720
    )
      throw fail(400, "扫描间隔为 1–720 小时");
    fields.intervalHours = value as number;
  }
  return fields;
}

export async function updateSubscription(
  pool: Pool,
  id: unknown,
  input: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  const key = checkId(id);
  if (!isRecord(input)) throw fail(400, "修改格式不正确");
  const fields = parseFields(input);
  if (input.name !== undefined && !fields.name) throw fail(400, "名称不能为空");
  const result = await pool.query(
    `UPDATE subscriptions SET
      name=coalesce($2,name),enabled=coalesce($3,enabled),
      interval_hours=coalesce($4,interval_hours)
      WHERE id=$1`,
    [
      key,
      fields.name ?? null,
      fields.enabled ?? null,
      fields.intervalHours ?? null,
    ],
  );
  if (!result.rowCount) throw fail(404, "订阅不存在", "NOT_FOUND");
  if (fields.enabled === false) await stopActive(key);
  return (await readSubscription(pool, key))!;
}

export async function deleteSubscription(
  pool: Pool,
  id: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  const key = checkId(id);
  const result = await pool.query("DELETE FROM subscriptions WHERE id=$1", [
    key,
  ]);
  if (!result.rowCount) throw fail(404, "订阅不存在", "NOT_FOUND");
  await stopActive(key);
  return { deleted: true };
}

async function readSubscription(pool: Pool, id: string) {
  const result = await pool.query<Row>(
    `SELECT ${columns} FROM subscriptions WHERE id=$1`,
    [id],
  );
  return result.rows[0] ? toSubscription(result.rows[0]) : null;
}

const activeScans = new Map<
  string,
  {
    controller: AbortController;
    done: Promise<ScanResult>;
  }
>();

async function stopActive(id: string) {
  const active = activeScans.get(id);
  if (!active) return;
  active.controller.abort();
  await active.done;
}

export async function stopScan(pool: Pool, id: unknown, actor: Actor) {
  requireAdmin(actor);
  const key = checkId(id);
  await stopActive(key);
  const subscription = await readSubscription(pool, key);
  if (!subscription) throw fail(404, "订阅不存在", "NOT_FOUND");
  return subscription;
}

function runScan(
  pool: Pool,
  row: Row,
  readers: SubmissionReaders,
  parent?: AbortSignal,
) {
  const controller = new AbortController();
  const signal = parent
    ? AbortSignal.any([parent, controller.signal])
    : controller.signal;
  const done = scan(pool, row, readers, signal).finally(() => {
    activeScans.delete(row.id);
  });
  activeScans.set(row.id, { controller, done });
  return done;
}

/**
 * 立即扫描：在后台开始，接口马上返回；网页轮询列表看结果
 * @returns 已经在扫描时为 409
 */
export async function startScan(
  pool: Pool,
  id: unknown,
  actor: Actor,
  readers: SubmissionReaders,
) {
  requireAdmin(actor);
  const key = checkId(id);
  const claimed = await claim(pool, key);
  if (!claimed) {
    if (!(await readSubscription(pool, key)))
      throw fail(404, "订阅不存在", "NOT_FOUND");
    throw fail(409, "正在扫描，请稍后查看结果", "SUBSCRIPTION_RUNNING");
  }
  void runScan(pool, claimed, readers).catch((error) =>
    console.warn("Subscription scan failed", error),
  );
  return { started: true };
}

/** 占用一个订阅（没有在扫描中的才能占用），返回它的配置 */
async function claim(pool: Pool, id: string) {
  if (activeScans.has(id)) return null;
  const result = await pool.query<Row>(
    `UPDATE subscriptions SET running_since=now()
      WHERE id=$1 AND (running_since IS NULL OR running_since < now()-interval '${STALE_RUN}')
      RETURNING ${columns.replace(/running_since IS NOT NULL[^,]*AS running/, "true AS running")}`,
    [id],
  );
  return result.rows[0] ?? null;
}

/**
 * 扫描一个订阅：按页读取来源，跳过已在库里的视频（含被排除的），
 * 新视频交给收录流水线，从详情判定为未审核或待入库。
 */
async function scan(
  pool: Pool,
  subscription: Row,
  readers: SubmissionReaders,
  signal: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    known: 0,
    failed: 0,
  };
  // 状态页「最近动态」的一条记录，扫描过程中按页更新进度
  const run = await startRun(
    pool,
    "subscription",
    subscription.name,
    subscription.id,
  );
  if (subscription.kind === "video")
    return scanVideo(pool, subscription, readers, run, signal);
  let pages = 0;
  // 最新在前的来源平时只读到没有新视频为止；每隔几次（设置项）完整读一遍，
  // 顺带确认库里这些视频还在
  const { fullScanEvery } = await readSettings(pool);
  const sinceFull = subscription.cursor?.sinceFull ?? 0;
  const incremental =
    newestFirst.has(subscription.kind) &&
    subscription.cursor?.complete === true &&
    sinceFull + 1 < fullScanEvery;
  let complete = subscription.cursor?.complete === true;
  let fullPass = false;
  const resume = subscription.cursor?.resume;
  let page = resume?.page ?? 1;
  let after = resume?.after;
  let errorMessage: string | null = null;
  let cursor: Row["cursor"];
  try {
    const limit = incremental ? LATER_SCAN_PAGES : FULL_SCAN_PAGES;
    while (page <= limit) {
      signal.throwIfAborted();
      const result = await readers.source({
        kind: subscription.kind,
        input: subscription.target,
        page,
        after,
        signal,
      });
      signal.throwIfAborted();
      if (!result.items) throw new Error(result.message || "来源列表读取失败");
      const items = result.items.filter(
        (item) => item.bvid && !item.unavailable,
      );
      // 列表里出现的视频还公开可见，算作刚确认过
      await confirmListed(
        pool,
        items.map((item) => item.bvid!),
      );
      counts.found += items.length;
      const known = new Set(
        (
          await pool.query<{ bvid: string }>(
            "SELECT DISTINCT bvid FROM videos WHERE bvid=ANY($1)",
            [items.map((item) => item.bvid)],
          )
        ).rows.map((row) => row.bvid),
      );
      const fresh = items.filter((item) => !known.has(item.bvid!));
      counts.known += items.length - fresh.length;
      for (let i = 0; i < fresh.length; i += 5) {
        const { results, rejection } = await collectVideos(
          pool,
          fresh.slice(i, i + 5).map((item) => ({
            line: item.bvid!,
            id: item.bvid!,
            page: null,
          })),
          {
            stopOnRejection: true,
            actor: scanner,
            readers,
            source: "subscription:" + subscription.id,
            signal,
          },
        );
        counts.created += results.filter((r) => r.status === "created").length;
        counts.failed += results.filter((r) => r.status === "failed").length;
        await updateRun(pool, run, { pages, ...counts }, createdIds(results));
        signal.throwIfAborted();
        if (rejection) throw rejection;
      }
      await updateRun(pool, run, { pages: ++pages, ...counts });
      if (result.finished) {
        complete = true;
        fullPass = !incremental;
        break;
      }
      if (incremental && !fresh.length && page !== resume?.page) break;
      page = (result.page ?? page) + 1;
      after = result.nextSourceCursor;
    }
    cursor = { complete, sinceFull: fullPass ? 0 : sinceFull + 1 };
  } catch (error) {
    if (!signal.aborted && isBilibiliRejection(error)) {
      cursor = { ...subscription.cursor, resume: { page, after } };
    } else {
      errorMessage = (error as Error).message || "扫描失败";
      cursor = { complete, sinceFull: sinceFull + 1 };
    }
  }
  return finish(pool, subscription.id, run, {
    counts,
    pages,
    error: errorMessage,
    cursor,
    stopped: signal.aborted,
  });
}

const createdIds = (results: readonly PartResult[]) =>
  results.flatMap((r) => (r.status === "created" ? [r.id] : []));

/**
 * 扫描一个视频的完整分 P 列表：按 cid 校正已有资源的序号和可用性，并收录新的分 P
 */
async function scanVideo(
  pool: Pool,
  subscription: Row,
  readers: SubmissionReaders,
  run: string,
  signal: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    known: 0,
    failed: 0,
  };
  let error: string | null = null;
  let created: string[] = [];
  let cursor: Row["cursor"] = { complete: true };
  try {
    const { results, rejection } = await collectVideos(
      pool,
      [{ line: subscription.target, id: subscription.target, page: null }],
      {
        stopOnRejection: true,
        actor: scanner,
        readers,
        source: "subscription:" + subscription.id,
        signal,
      },
    );
    counts.found = results.filter((r) => r.status !== "failed").length;
    counts.created = results.filter((r) => r.status === "created").length;
    created = createdIds(results);
    counts.known = results.filter(
      (r) => r.status === "exists" || r.status === "rejected",
    ).length;
    signal.throwIfAborted();
    if (rejection) throw rejection;
    const failure = results.find((r) => r.status === "failed");
    if (failure?.status === "failed") error = failure.message;
    else {
      // 读到了完整分 P 列表：库里这个视频的每个分 P 都按它更新可用性
      const pages = results.flatMap((r) =>
        r.status === "failed" ? [] : [{ cid: r.cid, page: r.page }],
      );
      // 订阅目标可能是 av 号，库里按 BV 号存，取结果里的 BV 号
      const bvid = results.find((r) => r.status !== "failed")?.bvid;
      if (bvid) {
        const rows = await pool.query<VideoState>(
          "SELECT id,cid,page,available FROM videos WHERE bvid=$1",
          [bvid],
        );
        await applyAvailability(
          pool,
          rows.rows,
          { status: "ok", pages },
          scanner,
        );
      }
    }
  } catch (cause) {
    if (!signal.aborted && isBilibiliRejection(cause))
      cursor = { resume: { page: 1 } };
    else error = (cause as Error).message || "扫描失败";
  }
  const pages = cursor.resume || signal.aborted ? 0 : 1;
  return finish(pool, subscription.id, run, {
    counts,
    pages,
    error,
    cursor,
    stopped: signal.aborted,
    created,
  });
}

async function finish(
  pool: Pool,
  id: string,
  run: string,
  {
    counts,
    pages,
    error,
    cursor,
    stopped,
    created = [],
  }: {
    counts: ScanResult;
    pages: number;
    error: string | null;
    cursor: Row["cursor"];
    stopped: boolean;
    created?: readonly string[];
  },
) {
  if (stopped) error = null;
  await transaction(pool, async (client) => {
    await client.query(
      `UPDATE subscriptions SET running_since=NULL,last_run_at=now(),
        last_result=$2,last_error=$3,cursor=$4,last_stopped=$5 WHERE id=$1`,
      [id, JSON.stringify(counts), error, JSON.stringify(cursor), stopped],
    );
    if (!stopped && cursor.resume && pages === 0 && counts.created === 0)
      await deleteRun(client, run);
    else
      await finishRun(
        client,
        run,
        { pages, ...counts },
        error,
        created,
        stopped,
      );
  });
  return counts;
}

/**
 * 扫描一个到期的订阅（启用、没在扫描、距上次扫描已超过间隔），没有到期的返回 null
 */
export async function runDueSubscription(
  pool: Pool,
  readers: SubmissionReaders,
  signal?: AbortSignal,
) {
  const due = await pool.query<{ id: string }>(
    `SELECT id FROM subscriptions
      WHERE enabled AND (running_since IS NULL OR running_since < now()-interval '${STALE_RUN}')
        AND (cursor ? 'resume' OR last_run_at IS NULL OR last_run_at + interval_hours*interval '1 hour' <= now())
      ORDER BY last_run_at NULLS FIRST,id LIMIT 1`,
  );
  const id = due.rows[0]?.id;
  if (!id) return null;
  const claimed = await claim(pool, id);
  return claimed ? runScan(pool, claimed, readers, signal) : null;
}

/** 后台任务是否在本进程里运行，以及下一轮的时间（状态页显示） */
export const backgroundJobs = { enabled: false, nextRoundAt: 0 };

/**
 * 在服务进程内定时运行订阅扫描和失效检查（docs/redesign.md §6）
 * 每轮最多扫描一个到期订阅、检查一批资源；请求都经过共享的 B 站限速
 */
export function startBackgroundJobs(
  pool: Pool,
  readers: SubmissionReaders,
  {
    intervalMs = 5 * 60 * 1000,
    log = (message: string, error?: unknown) => console.warn(message, error),
  }: {
    intervalMs?: number;
    log?: (message: string, error?: unknown) => void;
  } = {},
) {
  let running = false;
  backgroundJobs.enabled = true;
  backgroundJobs.nextRoundAt = Date.now() + 60 * 1000;
  const tick = async () => {
    backgroundJobs.nextRoundAt = Date.now() + intervalMs;
    if (running) return;
    running = true;
    try {
      await runDueSubscription(pool, readers);
    } catch (error) {
      log("Subscription scan failed", error);
    }
    try {
      await runAvailability(pool, readers);
    } catch (error) {
      log("Availability check failed", error);
    }
    try {
      await expireStaleJobs(pool);
      await requestDueCollections(pool);
    } catch (error) {
      log("Worker jobs failed", error);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 60 * 1000);
  const timer = setInterval(tick, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    backgroundJobs.enabled = false;
    clearTimeout(first);
    clearInterval(timer);
  };
}

/**
 * 立即开始一次失效检查（不等运行间隔），在后台进行；网页刷新设置页看状态
 * @returns 已经在检查时 started 为 false
 */
export async function startAvailabilityCheck(
  pool: Pool,
  actor: Actor,
  readers: SubmissionReaders,
) {
  requireAdmin(actor);
  if (availabilityRunning()) return { started: false };
  void runAvailability(pool, readers, { force: true }).catch(() => {});
  return { started: true };
}
