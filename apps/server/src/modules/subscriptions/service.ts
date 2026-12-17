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
import type { SourceItem } from "@atlas/bilibili";
import {
  applyAvailability,
  availabilityRunning,
  confirmListed,
  recheckSoon,
  runAvailability,
} from "./availability.js";
import { queuedFullSql } from "./settings.js";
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
  // 新获取的全部分 P 数，其中未进入待入库的记入 reviewing
  created: number;
  reviewing: number;
  // 已在库里的分 P 数（含被排除的）
  known: number;
  // 读取详情或写入失败的视频数
  failed: number;
}

export interface Subscription {
  readonly id: string;
  readonly kind: SubscriptionKind;
  readonly target: string;
  readonly ownerMid: number | null;
  readonly ownerName: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly intervalHours: number;
  readonly running: boolean;
  readonly queuePosition: number | null;
  readonly queuedFull: boolean;
  readonly lastStopped: boolean;
  readonly lastRunAt: string | null;
  readonly lastResult: ScanResult | null;
  readonly lastError: string | null;
}

// 后台任务写入时的操作者；不能审核，收录的都是未审核
const scanner: Actor = { id: "subscription", username: "订阅", kind: "system" };

// 完整扫描最多读的页数（每页 20–30 个视频）；平时的增量扫描最多读的页数
const FULL_SCAN_PAGES = 200;
const LATER_SCAN_PAGES = 10;
// 仅回收进程中已找不到的过期占用，耗时超过一小时的活跃扫描也不能重复入队。
const STALE_RUN = "1 hour";

export const scanOrder = "last_run_at NULLS FIRST, id";
const canEnqueue = `(running_since IS NULL OR (running_since < now()-interval '${STALE_RUN}' AND id IS DISTINCT FROM $1))`;
const columns = `id,kind,target,name,enabled,interval_hours,queued_full,
  running_since IS NOT NULL AS running,
  to_json(last_run_at)#>>'{}' AS last_run_at,last_result,last_error,last_stopped,cursor`;

// 收藏夹的纯数字 target 是收藏夹编号，只有 UP 主订阅的纯数字才是 UID。
// 视频按 BV 查已收录的分 P；av 订阅还可以从该订阅收录的资源找到 UP 主。
const subscriptionRows = `WITH owned AS (
  SELECT ${columns},created_at,
    CASE WHEN queued THEN (row_number() OVER (PARTITION BY queued ORDER BY ${scanOrder}))::int END AS queue_position,
    CASE
      WHEN kind='uploader' AND target ~ '^[1-9][0-9]*$' THEN target
      WHEN kind='video' AND target LIKE 'av%' THEN (
        SELECT uploader_mid::text FROM videos
        WHERE source='subscription:'||s.id AND uploader_mid>0 LIMIT 1
      )
      WHEN kind='video' THEN (
        SELECT uploader_mid::text FROM videos
        WHERE bvid=s.target AND uploader_mid>0 LIMIT 1
      )
      ELSE substring(target FROM '(?i)^https?://space[.]bilibili[.]com/([1-9][0-9]*)(?:[/?#]|$)')
    END AS owner_mid
  FROM subscriptions s
), names AS (
  SELECT DISTINCT ON (owner_mid) owner_mid,name FROM owned
    WHERE kind='uploader' AND owner_mid IS NOT NULL AND name<>''
    ORDER BY owner_mid,created_at,id
)
SELECT owned.*,coalesce(nullif(u.name,''),names.name) AS owner_name
  FROM owned
  LEFT JOIN uploaders u ON u.mid::text=owned.owner_mid
  LEFT JOIN names USING (owner_mid)`;

type Row = {
  id: string;
  kind: SubscriptionKind;
  target: string;
  owner_mid: string | null;
  owner_name: string | null;
  name: string;
  enabled: boolean;
  interval_hours: number;
  running: boolean;
  queue_position: number | null;
  queued_full: boolean;
  last_stopped: boolean;
  last_run_at: string | null;
  last_result: ScanResult | null;
  last_error: string | null;
  // complete：第一次完整扫描已完成；sinceFull：距上次完整扫描的扫描次数
  cursor: {
    complete?: boolean;
    sinceFull?: number;
    // 完整扫描失败后，下次入队从第一页重扫，不提前触发定时扫描。
    retryFull?: true;
    // 受限时保存当前页的入口；页内已经写入的视频下轮会按 BV 号跳过。
    resume?: { page: number; after?: string };
    // 合集一次读全时用来读详情的成员；读不到它的合集面板就换一个
    anchor?: string;
  };
};

const toSubscription = (row: Row): Subscription => {
  const mid = Number(row.owner_mid);
  const ownerMid = Number.isSafeInteger(mid) && mid > 0 ? mid : null;
  return {
    id: row.id,
    kind: row.kind,
    target: row.target,
    ownerMid,
    ownerName: ownerMid === null ? null : row.owner_name,
    name: row.name,
    enabled: row.enabled,
    intervalHours: row.interval_hours,
    running: row.running,
    queuePosition: row.queue_position,
    queuedFull: row.queue_position !== null && row.queued_full,
    lastStopped: row.last_stopped,
    lastRunAt: row.last_run_at,
    lastResult: row.last_result,
    lastError: row.last_error,
  };
};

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
    `${subscriptionRows} ORDER BY created_at,id`,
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
      `INSERT INTO subscriptions(id,kind,target,name,interval_hours,queued,queued_full)
        VALUES($1,$2,$3,$4,$5,true,true)`,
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
  if (backgroundJobs.enabled && readers) wakeQueue(pool, readers);
  return readSubscription(pool, id);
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
  return readSubscription(pool, key);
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
  await queueFor(pool).stop(key);
  return { deleted: true };
}

async function readSubscription(pool: Pool, id: string) {
  const result = await pool.query<Row>(
    `SELECT * FROM (${subscriptionRows}) AS listed WHERE id=$1`,
    [id],
  );
  if (!result.rows[0]) throw fail(404, "订阅不存在", "NOT_FOUND");
  return toSubscription(result.rows[0]);
}

type ScanTarget = Pick<
  Row,
  "id" | "name" | "kind" | "target" | "cursor" | "queued_full"
>;
type ClaimedScan = ScanTarget & { run: string };

// B 站的限速队列可能到请求排到队首才检查信号。停止时只中断等待读取，写库仍等提交或回滚。
function scanReaders(
  readers: SubmissionReaders,
  signal: AbortSignal,
): SubmissionReaders {
  async function read<T>(request: () => Promise<T>) {
    signal.throwIfAborted();
    const stopped = Promise.withResolvers<never>();
    const abort = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", abort);
    try {
      return await Promise.race([request(), stopped.promise]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  return {
    ...readers,
    source: (query) => read(() => readers.source(query)),
    video: (id) => read(() => readers.video(id, signal)),
  };
}

// 每个可写站点同时只扫一个订阅。数据库记录哪些订阅在排队，进程只持有当前扫描。
class ScanQueue {
  private draining?: Promise<ScanResult | null>;
  private claiming?: Promise<ClaimedScan | null>;
  private active?: {
    id: string;
    controller: AbortController;
    done: Promise<ScanResult>;
  };
  private requested = false;

  get runningId() {
    return this.active?.id ?? null;
  }

  async stop(id: string) {
    // 取消排队的 UPDATE 可能刚好排在领取之后，等领取结果回来再找控制器。
    await this.claiming;
    const active = this.active;
    if (active?.id !== id) return;
    active.controller.abort();
    await active.done;
  }

  wake(pool: Pool, readers: SubmissionReaders, signal?: AbortSignal) {
    this.requested = true;
    this.draining ??= this.drain(pool, readers, signal);
    return this.draining;
  }

  private async drain(
    pool: Pool,
    readers: SubmissionReaders,
    parent?: AbortSignal,
  ) {
    let result: ScanResult | null = null;
    try {
      do {
        // 查询空队列期间收到的新唤醒也要再查一轮。
        this.requested = false;
        this.claiming = claimNext(pool);
        const row = await this.claiming;
        this.claiming = undefined;
        if (!row) continue;
        const controller = new AbortController();
        const signal = parent
          ? AbortSignal.any([parent, controller.signal])
          : controller.signal;
        const done = scan(pool, row, scanReaders(readers, signal), signal);
        parent = undefined;
        this.active = { id: row.id, controller, done };
        try {
          result = await done;
        } catch (error) {
          console.warn("Subscription scan failed", error);
        } finally {
          this.active = undefined;
        }
        this.requested = true;
      } while (this.requested);
      return result;
    } finally {
      this.claiming = undefined;
      this.draining = undefined;
    }
  }
}

const queues = new WeakMap<Pool, ScanQueue>();
function queueFor(pool: Pool) {
  let queue = queues.get(pool);
  if (!queue) {
    queue = new ScanQueue();
    queues.set(pool, queue);
  }
  return queue;
}

function wakeQueue(pool: Pool, readers: SubmissionReaders) {
  void queueFor(pool)
    .wake(pool, readers)
    .catch((error) => console.warn("Subscription queue failed", error));
}

export async function stopScan(pool: Pool, id: unknown, actor: Actor) {
  requireAdmin(actor);
  const key = checkId(id);
  await pool.query("UPDATE subscriptions SET queued=false WHERE id=$1", [key]);
  await queueFor(pool).stop(key);
  return readSubscription(pool, key);
}

/** 手动请求只将空闲的订阅加入队列。 */
export async function startScan(
  pool: Pool,
  id: unknown,
  actor: Actor,
  readers: SubmissionReaders,
) {
  requireAdmin(actor);
  const key = checkId(id);
  await pool.query(
    `UPDATE subscriptions SET queued=true,queued_full=${queuedFullSql},running_since=NULL
       WHERE id=$2 AND NOT queued AND ${canEnqueue}`,
    [queueFor(pool).runningId, key],
  );
  wakeQueue(pool, readers);
  return readSubscription(pool, key);
}

/** 领取队首和登记运行记录一起提交，启动失败时订阅仍在队列里。 */
function claimNext(pool: Pool) {
  return transaction(pool, async (client) => {
    const { rows } = await client.query<ScanTarget>(
      `UPDATE subscriptions SET running_since=now(),queued=false
        WHERE id=(SELECT id FROM subscriptions WHERE queued
          ORDER BY ${scanOrder} LIMIT 1 FOR UPDATE)
        RETURNING id,name,kind,target,cursor,queued_full`,
    );
    const row = rows[0];
    if (!row) return null;
    const run = await startRun(client, "subscription", row.name, row.id, {
      full: row.queued_full,
    });
    return { ...row, run };
  });
}

/**
 * 挑出需要读详情的视频。优先逐个比 cid，其次比可用分 P 的总时长，最后比分 P 数。
 * 已排除的资源仍在表里，算已收录；被忽略（已删除）的算缺。
 */
async function uncollectedParts(
  pool: Pool,
  items: readonly SourceItem[],
  counts: ScanResult,
) {
  const { rows } = await pool.query<{
    bvid: string;
    parts: number;
    cids: string[];
    duration: number;
  }>(
    `SELECT bvid,count(*)::int AS parts,array_agg(cid::text) AS cids,
            coalesce(sum(duration_sec) FILTER (WHERE available),0)::int AS duration
       FROM videos WHERE bvid=ANY($1) GROUP BY bvid`,
    [items.map((item) => item.bvid!)],
  );
  const existing = new Map(
    rows.map((row) => [
      row.bvid,
      {
        parts: row.parts,
        cids: new Set(row.cids.map(Number)),
        duration: row.duration,
      },
    ]),
  );
  for (const row of rows) counts.known += row.parts;
  return items.filter((item) => {
    const known = existing.get(item.bvid!);
    if (!known) return true;
    if (item.cids?.length)
      return !item.cids.every((cid) => known.cids.has(cid));
    if (item.duration !== undefined) return item.duration !== known.duration;
    // 缺少时长时，只有分 P 数增加才补收。库里保留了失效的分 P，条数可能比列表多。
    return item.partCount !== undefined && known.parts < item.partCount;
  });
}

function collectSubscriptionVideos(
  pool: Pool,
  subscription: ClaimedScan,
  readers: SubmissionReaders,
  signal: AbortSignal,
  ids: string[],
) {
  return collectVideos(
    pool,
    ids.map((id) => ({ line: id, id, page: null })),
    {
      stopOnRejection: true,
      actor: scanner,
      readers,
      source: "subscription:" + subscription.id,
      signal,
      async syncParts(rows, parts) {
        const pages = parts.map((part) => ({
          cid: Number(part.cid),
          page: Number(part.page),
        }));
        await applyAvailability(pool, rows, { status: "ok", pages }, scanner);
      },
    },
  );
}

// 进度每次写入都会替换整份数据，始终沿用领到的扫描模式。
const scanProgress = (
  subscription: ClaimedScan,
  pages: number,
  counts: ScanResult,
) => ({
  full: subscription.queued_full,
  pages,
  ...counts,
});

/**
 * 扫描一个订阅：按页读取来源，跳过库里已经收全分 P 的视频（含被排除的），
 * 缺分 P 的和新视频交给收录流水线，从详情判定为未审核或待入库。
 */
async function scan(
  pool: Pool,
  subscription: ClaimedScan,
  readers: SubmissionReaders,
  signal: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    reviewing: 0,
    known: 0,
    failed: 0,
  };
  const { run } = subscription;
  if (subscription.kind === "video")
    return scanVideo(pool, subscription, readers, signal);
  let pages = 0;
  // 最新在前的来源平时只读到没有新视频为止；每隔几次（设置项）完整读一遍，
  // 顺带确认库里这些视频还在
  const sinceFull = subscription.cursor?.sinceFull ?? 0;
  let complete = subscription.cursor?.complete === true;
  let fullPass = false;
  const resume = subscription.cursor?.resume;
  let page = resume?.page ?? 1;
  let after = resume?.after;
  let anchor =
    subscription.kind === "season" ? subscription.cursor?.anchor : undefined;
  let errorMessage: string | null = null;
  let cursor: Row["cursor"];
  try {
    const incremental = !subscription.queued_full;
    const limit = incremental ? LATER_SCAN_PAGES : FULL_SCAN_PAGES;
    // 列表里出现的视频还公开可见，算作刚确认过；缺分 P 的交给收录流水线补齐。
    // 显示失效的不收录、不计数，只让失效检查尽快复查库里对应的资源
    const collectListing = async (items: readonly SourceItem[]) => {
      await recheckSoon(
        pool,
        items.flatMap((item) =>
          item.bvid && item.unavailable ? [item.bvid] : [],
        ),
      );
      const listed = items.filter((item) => item.bvid && !item.unavailable);
      if (!listed.length) return 0;
      await confirmListed(
        pool,
        listed.map((item) => item.bvid!),
      );
      counts.found += listed.length;
      const fresh = await uncollectedParts(pool, listed, counts);
      for (let i = 0; i < fresh.length; i += 5) {
        const { results, reviewing, rejection } =
          await collectSubscriptionVideos(
            pool,
            subscription,
            readers,
            signal,
            fresh.slice(i, i + 5).map((item) => item.bvid!),
          );
        counts.created += results.filter((r) => r.status === "created").length;
        counts.reviewing += reviewing;
        counts.failed += results.filter((r) => r.status === "failed").length;
        await updateRun(
          pool,
          run,
          scanProgress(subscription, pages, counts),
          createdIds(results),
        );
        signal.throwIfAborted();
        if (rejection) throw rejection;
      }
      return fresh.length;
    };
    // 合集：视频详情里的合集面板带每个视频的完整分 P，一次读完就不用翻列表
    const whole =
      subscription.kind === "season" && readers.collection
        ? await readers.collection({
            input: subscription.target,
            anchor,
            signal,
          })
        : null;
    if (whole?.items?.length) {
      await collectListing(whole.items);
      pages = 1;
      anchor = whole.anchor ?? anchor;
      complete = true;
      fullPass = true;
      await updateRun(pool, run, scanProgress(subscription, pages, counts));
    } else {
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
        if (!result.items)
          throw new Error(result.message || "来源列表读取失败");
        // 合集读不全退回逐页读时，用第一页的第一个有效成员当下次的入口
        const first = result.items.find(
          (item) => item.bvid && !item.unavailable,
        );
        if (subscription.kind === "season" && pages === 0 && first)
          anchor = first.bvid!;
        const fresh = await collectListing(result.items);
        pages++;
        await updateRun(pool, run, scanProgress(subscription, pages, counts));
        if (result.finished) {
          complete = true;
          fullPass = !incremental;
          break;
        }
        if (incremental && !fresh && page !== resume?.page) break;
        page = (result.page ?? page) + 1;
        after = result.nextSourceCursor;
      }
    }
    cursor = {
      complete,
      sinceFull: fullPass ? 0 : sinceFull + 1,
      ...(anchor ? { anchor } : {}),
    };
  } catch (error) {
    if (!signal.aborted && isBilibiliRejection(error)) {
      cursor = { ...subscription.cursor, resume: { page, after } };
    } else {
      errorMessage = (error as Error).message || "扫描失败";
      cursor =
        subscription.queued_full && !signal.aborted
          ? { complete, sinceFull, retryFull: true }
          : { complete, sinceFull: sinceFull + 1 };
    }
  }
  return finish(pool, subscription, {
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
  subscription: ClaimedScan,
  readers: SubmissionReaders,
  signal: AbortSignal,
): Promise<ScanResult> {
  const counts: ScanResult = {
    found: 0,
    created: 0,
    reviewing: 0,
    known: 0,
    failed: 0,
  };
  let error: string | null = null;
  let created: string[] = [];
  let cursor: Row["cursor"] = { complete: true };
  try {
    const { results, reviewing, rejection } = await collectSubscriptionVideos(
      pool,
      subscription,
      readers,
      signal,
      [subscription.target],
    );
    counts.found = results.filter((r) => r.status !== "failed").length;
    counts.created = results.filter((r) => r.status === "created").length;
    counts.reviewing = reviewing;
    created = createdIds(results);
    counts.known = results.filter(
      (r) => r.status === "exists" || r.status === "rejected",
    ).length;
    signal.throwIfAborted();
    if (rejection) throw rejection;
    const failure = results.find((r) => r.status === "failed");
    if (failure?.status === "failed") error = failure.message;
  } catch (cause) {
    if (!signal.aborted && isBilibiliRejection(cause))
      cursor = { resume: { page: 1 } };
    else error = (cause as Error).message || "扫描失败";
  }
  const pages = cursor.resume || signal.aborted ? 0 : 1;
  return finish(pool, subscription, {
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
  subscription: ClaimedScan,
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
  const { id, run } = subscription;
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
        scanProgress(subscription, pages, counts),
        error,
        created,
        stopped,
      );
  });
  return counts;
}

/** 每轮只将到期订阅入队一次。受限时留下的断点等下一轮再试。 */
export async function runDueSubscription(
  pool: Pool,
  readers: SubmissionReaders,
  signal?: AbortSignal,
) {
  const queue = queueFor(pool);
  await pool.query(
    `UPDATE subscriptions SET queued=true,queued_full=${queuedFullSql},running_since=NULL
       WHERE enabled AND NOT queued AND ${canEnqueue}
         AND (cursor ? 'resume' OR last_run_at IS NULL OR last_run_at + interval_hours*interval '1 hour' <= now())`,
    [queue.runningId],
  );
  return queue.wake(pool, readers, signal);
}

/** 后台任务是否在本进程里运行，以及下一轮的时间（状态页显示） */
export const backgroundJobs = { enabled: false, nextRoundAt: 0 };

/**
 * 在服务进程内定时运行订阅扫描和失效检查（docs/redesign.md §6）
 * 定时将到期订阅加入队列，失效检查和外部任务独立调度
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
  wakeQueue(pool, readers);
  backgroundJobs.nextRoundAt = Date.now() + 60 * 1000;
  const tick = async () => {
    backgroundJobs.nextRoundAt = Date.now() + intervalMs;
    if (running) return;
    running = true;
    void runDueSubscription(pool, readers).catch((error) =>
      log("Subscription scan failed", error),
    );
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
