import type { Pool } from "pg";
import { matchedKaraokeKeywords } from "@atlas/shared/rules/search-rules";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import {
  canReview,
  checkId,
  fail,
  isRecord,
  newId,
} from "@/modules/catalog/model.js";
import { parseSubmission } from "@/modules/submissions/links.js";
import { collectVideos } from "@/modules/submissions/service.js";
import type { SubmissionReaders } from "@/modules/submissions/service.js";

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
  // 已在库里的视频数（含被拒绝的）
  known: number;
  // 标题不含卡拉 OK 关键词而跳过的视频数
  skipped: number;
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
  readonly keywordFilter: boolean;
  readonly running: boolean;
  readonly lastRunAt: string | null;
  readonly lastResult: ScanResult | null;
  readonly lastError: string | null;
}

// 后台任务写入时的操作者；不能审核，收录的都是未审核
const scanner: Actor = { id: "subscription", username: "订阅", kind: "system" };
const checker: Actor = { id: "checker", username: "失效检查", kind: "system" };

// 最新在前的来源：第一次完整扫描后，只读到没有新视频的那一页为止
const newestFirst = new Set<SubscriptionKind>(["uploader", "favorite"]);
const FIRST_SCAN_PAGES = 50;
const LATER_SCAN_PAGES = 10;
// 扫描最长占用时间，超过后认为进程中断，可以重新开始
const STALE_RUN = "1 hour";

const columns = `id,kind,target,name,enabled,interval_hours,keyword_filter,
  running_since IS NOT NULL AND running_since > now()-interval '${STALE_RUN}' AS running,
  to_json(last_run_at)#>>'{}' AS last_run_at,last_result,last_error,cursor`;

type Row = {
  id: string;
  kind: SubscriptionKind;
  target: string;
  name: string;
  enabled: boolean;
  interval_hours: number;
  keyword_filter: boolean;
  running: boolean;
  last_run_at: string | null;
  last_result: ScanResult | null;
  last_error: string | null;
  cursor: { complete?: boolean };
};

const toSubscription = (row: Row): Subscription => ({
  id: row.id,
  kind: row.kind,
  target: row.target,
  name: row.name,
  enabled: row.enabled,
  intervalHours: row.interval_hours,
  keywordFilter: row.keyword_filter,
  running: row.running,
  lastRunAt: row.last_run_at,
  lastResult: row.last_result,
  lastError: row.last_error,
});

function requireAdmin(actor: Actor) {
  if (!canReview(actor))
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
 * @param input { link, name?, intervalHours?, keywordFilter? }
 * @param readers 订阅视频分 P 时读取视频标题作为默认名称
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
  if (!name && target.kind === "video" && readers)
    name = await readers
      .video(target.input)
      .then((video) => video.title.slice(0, 100))
      .catch(() => undefined);
  const id = newId("u");
  try {
    await pool.query(
      `INSERT INTO subscriptions(id,kind,target,name,interval_hours,keyword_filter)
        VALUES($1,$2,$3,$4,$5,$6)`,
      [
        id,
        target.kind,
        target.input,
        name ?? kindNames[target.kind] + " " + shortTarget(target.input),
        fields.intervalHours ?? 24,
        fields.keywordFilter ?? target.kind === "uploader",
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
    keywordFilter?: boolean;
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
  if (input.keywordFilter !== undefined) {
    if (typeof input.keywordFilter !== "boolean")
      throw fail(400, "关键词过滤设置不正确");
    fields.keywordFilter = input.keywordFilter;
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
  const result = await pool.query(
    `UPDATE subscriptions SET
      name=coalesce($2,name),enabled=coalesce($3,enabled),
      interval_hours=coalesce($4,interval_hours),keyword_filter=coalesce($5,keyword_filter)
      WHERE id=$1`,
    [
      key,
      fields.name ?? null,
      fields.enabled ?? null,
      fields.intervalHours ?? null,
      fields.keywordFilter ?? null,
    ],
  );
  if (!result.rowCount) throw fail(404, "订阅不存在", "NOT_FOUND");
  return (await readSubscription(pool, key))!;
}

export async function deleteSubscription(
  pool: Pool,
  id: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  const result = await pool.query("DELETE FROM subscriptions WHERE id=$1", [
    checkId(id),
  ]);
  if (!result.rowCount) throw fail(404, "订阅不存在", "NOT_FOUND");
  return { deleted: true };
}

async function readSubscription(pool: Pool, id: string) {
  const result = await pool.query<Row>(
    `SELECT ${columns} FROM subscriptions WHERE id=$1`,
    [id],
  );
  return result.rows[0] ? toSubscription(result.rows[0]) : null;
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
  void scan(pool, claimed, readers).catch(() => {});
  return { started: true };
}

/** 占用一个订阅（没有在扫描中的才能占用），返回它的配置 */
async function claim(pool: Pool, id: string) {
  const result = await pool.query<Row>(
    `UPDATE subscriptions SET running_since=now()
      WHERE id=$1 AND (running_since IS NULL OR running_since < now()-interval '${STALE_RUN}')
      RETURNING ${columns.replace(/running_since IS NOT NULL[^,]*AS running/, "true AS running")}`,
    [id],
  );
  return result.rows[0] ?? null;
}

/**
 * 扫描一个订阅：按页读取来源，跳过已在库里的视频（含被拒绝的），
 * UP 主订阅默认只收标题含卡拉 OK 关键词的，新视频交给收录流水线写成未审核
 */
async function scan(
  pool: Pool,
  subscription: Row,
  readers: SubmissionReaders,
  signal?: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    known: 0,
    skipped: 0,
    failed: 0,
  };
  if (subscription.kind === "video")
    return scanVideo(pool, subscription, readers, signal);
  const incremental =
    newestFirst.has(subscription.kind) &&
    subscription.cursor?.complete === true;
  let complete = subscription.cursor?.complete === true;
  try {
    let page = 1,
      after: string | undefined;
    const limit = incremental ? LATER_SCAN_PAGES : FIRST_SCAN_PAGES;
    while (page <= limit) {
      const result = await readers.source({
        kind: subscription.kind,
        input: subscription.target,
        page,
        after,
        signal,
      });
      if (!result.items) throw new Error(result.message || "来源列表读取失败");
      const items = result.items.filter(
        (item) => item.bvid && !item.unavailable,
      );
      counts.found += items.length;
      const wanted = subscription.keyword_filter
        ? items.filter(
            (item) => matchedKaraokeKeywords(item.title ?? "").length > 0,
          )
        : items;
      counts.skipped += items.length - wanted.length;
      const known = new Set(
        (
          await pool.query<{ bvid: string }>(
            "SELECT DISTINCT bvid FROM videos WHERE bvid=ANY($1)",
            [wanted.map((item) => item.bvid)],
          )
        ).rows.map((row) => row.bvid),
      );
      const fresh = wanted.filter((item) => !known.has(item.bvid!));
      counts.known += wanted.length - fresh.length;
      for (let i = 0; i < fresh.length; i += 5) {
        const results = await collectVideos(
          pool,
          fresh.slice(i, i + 5).map((item) => ({
            line: item.bvid!,
            id: item.bvid!,
            page: null,
          })),
          {
            actor: scanner,
            readers,
            source: "subscription:" + subscription.id,
            signal,
          },
        );
        counts.created += results.filter((r) => r.status === "created").length;
        counts.failed += results.filter((r) => r.status === "failed").length;
      }
      if (result.finished) {
        complete = true;
        break;
      }
      if (incremental && !fresh.length) break;
      page = (result.page ?? page) + 1;
      after = result.nextSourceCursor;
    }
    await finish(pool, subscription.id, counts, null, complete);
  } catch (error) {
    await finish(
      pool,
      subscription.id,
      counts,
      (error as Error).message || "扫描失败",
      complete,
    );
  }
  return counts;
}

/**
 * 扫描一个视频的分 P：已收录的（含被拒绝的）跳过，新出现的分 P 收录为未审核
 */
async function scanVideo(
  pool: Pool,
  subscription: Row,
  readers: SubmissionReaders,
  signal?: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    known: 0,
    skipped: 0,
    failed: 0,
  };
  let error: string | null = null;
  try {
    const results = await collectVideos(
      pool,
      [{ line: subscription.target, id: subscription.target, page: null }],
      {
        actor: scanner,
        readers,
        source: "subscription:" + subscription.id,
        signal,
      },
    );
    const failure = results.find((r) => r.status === "failed");
    if (failure?.status === "failed") error = failure.message;
    counts.found = results.filter((r) => r.status !== "failed").length;
    counts.created = results.filter((r) => r.status === "created").length;
    counts.known = results.filter(
      (r) => r.status === "exists" || r.status === "rejected",
    ).length;
  } catch (cause) {
    error = (cause as Error).message || "扫描失败";
  }
  await finish(pool, subscription.id, counts, error, true);
  return counts;
}

async function finish(
  pool: Pool,
  id: string,
  counts: ScanResult,
  error: string | null,
  complete: boolean,
) {
  await pool.query(
    `UPDATE subscriptions SET running_since=NULL,last_run_at=now(),
      last_result=$2,last_error=$3,cursor=$4 WHERE id=$1`,
    [id, JSON.stringify(counts), error, JSON.stringify({ complete })],
  );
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
        AND (last_run_at IS NULL OR last_run_at + interval_hours*interval '1 hour' <= now())
      ORDER BY last_run_at NULLS FIRST,id LIMIT 1`,
  );
  const id = due.rows[0]?.id;
  if (!id) return null;
  const claimed = await claim(pool, id);
  return claimed ? scan(pool, claimed, readers, signal) : null;
}

/**
 * 失效检查：取最久没检查的一批资源，按 BV 号查询；
 * 确定失效的标为不可用（不删除），恢复的标回可用，查不清的不改
 * @returns 本轮检查的资源数与状态变化数
 */
export async function checkAvailability(
  pool: Pool,
  readers: SubmissionReaders,
  { batch = 10, signal }: { batch?: number; signal?: AbortSignal } = {},
) {
  const claimed = await pool.query<{
    id: string;
    bvid: string;
    page: number;
    available: boolean;
  }>(
    `UPDATE videos SET checked_at=now() WHERE id IN (
       SELECT id FROM videos WHERE review<>'rejected'
       ORDER BY checked_at NULLS FIRST,id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id,bvid,page,available`,
    [batch],
  );
  const byBvid = new Map<string, typeof claimed.rows>();
  for (const row of claimed.rows)
    byBvid.set(row.bvid, [...(byBvid.get(row.bvid) ?? []), row]);
  let changed = 0;
  for (const [bvid, rows] of byBvid) {
    const state = await readers.availability(bvid, signal);
    if (state.status === "unknown") continue;
    for (const row of rows) {
      const available = state.status === "ok" && state.pages.includes(row.page);
      const reason =
        state.status === "gone"
          ? state.reason
          : available
            ? null
            : "分 P 已不存在";
      if (available !== row.available) {
        await applyChanges(
          pool,
          [{ type: "video.update", id: row.id, data: { available } }],
          checker,
        );
        changed++;
      }
      await pool.query("UPDATE videos SET unavailable_reason=$2 WHERE id=$1", [
        row.id,
        reason,
      ]);
    }
  }
  return { checked: claimed.rows.length, changed };
}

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
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueSubscription(pool, readers);
    } catch (error) {
      log("Subscription scan failed", error);
    }
    try {
      await checkAvailability(pool, readers);
    } catch (error) {
      log("Availability check failed", error);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 60 * 1000);
  const timer = setInterval(tick, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
