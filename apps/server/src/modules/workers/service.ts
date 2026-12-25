import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import {
  actorKey,
  canManage,
  fail,
  isRecord,
} from "@/modules/catalog/model.js";
import { finishRun, startRun, updateRun } from "@/modules/status/runs.js";
import { canRunJob, requireKeyAction } from "@/modules/keys/permissions.js";

/**
 * 外部工作程序协议（docs/importer.md §4.2）：工作程序主动连本站，本站从不连它。
 * 一个 API Key 就是一个工作程序：心跳、领任务、报进度都按 Key 认人，别的 Key 冒充不了。
 * 本站建任务 → 工作程序轮询领走 → 报进度 → 报结束。进度与结果写进状态页的运行记录。
 * 不只给企划导入用，以后别的独立进程也用同一套。
 */

// 多久没收到心跳算离线
export const OFFLINE_AFTER_SECONDS = 180;
// 领走的任务多久没有进度算中断，回到队列等别人领
const STALE_MINUTES = 10;
// 同一个任务最多被领几次
const MAX_ATTEMPTS = 3;
// 任务种类：小写字母、数字、冒号、短横线，如 import:bandori
const kindPattern = /^[a-z0-9][a-z0-9:-]{0,40}$/;

export interface WorkerJob {
  id: string;
  kind: string;
  label: string;
  params: Record<string, unknown>;
  // stopped：被管理员取消，不算失败
  status: "queued" | "running" | "done" | "failed" | "stopped";
  requestedBy: string;
  worker: string | null;
  attempts: number;
  runId: string | null;
  result: unknown;
  error: string | null;
  createdAt: string;
  claimedAt: string | null;
  finishedAt: string | null;
}

const jobColumns = `id::text,kind,label,params,status,requested_by AS "requestedBy",
  worker,attempts,run_id::text AS "runId",result,error,
  to_json(created_at)#>>'{}' AS "createdAt",
  to_json(claimed_at)#>>'{}' AS "claimedAt",
  to_json(finished_at)#>>'{}' AS "finishedAt"`;

function requireAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以查看工作程序与任务", "REVIEW_FORBIDDEN");
}

/** 工作程序接口只能用 API Key 调：Key 就是工作程序的身份 */
function requireWorker(actor: Actor) {
  if (actor.kind !== "key")
    throw fail(403, "请用 API Key 调用工作程序接口", "KEY_REQUIRED");
  return actor.id;
}

interface VocalProgress {
  model?: string;
  state: "running" | "paused" | "idle";
  startedAt: string | null;
  total: number;
  done: number;
  on: number;
  off: number;
  undecided: number;
  failed: number;
}

export interface VocalWorker extends VocalProgress {
  lastSeenAt: string;
}

// 每个 Key 只保留最近一次上报，重启后由下一次心跳恢复。
const vocalReports = new Map<string, VocalProgress>();

function parseVocalProgress(input: unknown): VocalProgress {
  if (!isRecord(input)) throw fail(400, "人声检测进度格式不正确");
  const { state, startedAt, model } = input;
  if (
    model !== undefined &&
    (typeof model !== "string" || !/^[a-z0-9-]{1,40}$/.test(model))
  )
    throw fail(400, "人声检测模型名须为 1–40 个小写字母、数字或连字符");
  if (state !== "running" && state !== "paused" && state !== "idle")
    throw fail(400, "人声检测状态不正确");
  const count = (value: unknown) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw fail(400, "人声检测数量须为非负整数");
    return value;
  };
  const total = count(input.total);
  const on = count(input.on);
  const off = count(input.off);
  const undecided = count(input.undecided);
  const failed = count(input.failed);
  const done = on + off + undecided + failed;
  if (done > total || (input.done !== undefined && input.done !== done))
    throw fail(400, "人声检测进度与结果数量不符");
  const start = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  if (state !== "idle" && (!total || !Number.isFinite(start)))
    throw fail(400, "请提供检测批次的开始时间和总数");
  return {
    ...(model !== undefined && { model }),
    state,
    startedAt: Number.isFinite(start) ? new Date(start).toISOString() : null,
    total,
    done,
    on,
    off,
    undecided,
    failed,
  };
}

/** 公开状态只列出在线且仍有权限的程序，按注册顺序返回进度。 */
export async function readVocalWorkers(
  db: DatabaseQuery,
): Promise<VocalWorker[]> {
  if (!vocalReports.size) return [];
  const reports = new Map(vocalReports);
  const { rows } = await db.query<{ id: string; lastSeenAt: string }>(
    `SELECT id,to_json(last_seen_at)#>>'{}' AS "lastSeenAt"
      FROM api_keys WHERE revoked_at IS NULL AND 'vocal'=ANY(scopes)
      AND last_seen_at > now()-$1::int*interval '1 second' ORDER BY created_at,id`,
    [OFFLINE_AFTER_SECONDS],
  );
  const online: VocalWorker[] = [];
  for (const { id, lastSeenAt } of rows) {
    const progress = reports.get(id);
    if (progress) online.push({ ...progress, lastSeenAt });
    reports.delete(id);
  }
  // 清理离线记录时保留查询过程中刚收到的心跳。
  for (const [id, progress] of reports) {
    if (vocalReports.get(id) === progress) vocalReports.delete(id);
  }
  return online;
}

/** 心跳：登记版本、能做的任务种类和可选的人声检测进度。 */
export async function heartbeat(
  db: DatabaseQuery,
  input: unknown,
  actor: Actor,
) {
  const key = requireWorker(actor);
  if (!isRecord(input)) throw fail(400, "心跳格式不正确");
  let vocal: VocalProgress | undefined;
  if (input.vocal !== undefined) {
    requireKeyAction(actor, "reportVocal");
    vocal = parseVocalProgress(input.vocal);
  }
  const version =
    typeof input.version === "string" ? input.version.slice(0, 40) : "";
  const capabilities = Array.isArray(input.capabilities)
    ? input.capabilities.filter(
        (item): item is string =>
          typeof item === "string" &&
          kindPattern.test(item) &&
          // 只登记这个 Key 被允许做的种类，别的报了也领不到
          canRunJob(actor, item),
      )
    : [];
  await db.query(
    "UPDATE api_keys SET version=$2,capabilities=$3,last_seen_at=now() WHERE id=$1",
    [key, version, capabilities],
  );
  if (vocal) vocalReports.set(key, vocal);
  else vocalReports.delete(key);
  return { ok: true };
}

/** 已登记的工作程序（有效的 API Key）与是否在线（管理员看） */
export async function listWorkers(db: DatabaseQuery, actor: Actor) {
  requireAdmin(actor);
  return (
    await db.query<{
      id: string;
      name: string;
      version: string;
      capabilities: string[];
      scopes: string[];
      createdAt: string;
      lastSeenAt: string | null;
      online: boolean;
    }>(
      `SELECT id,name,version,capabilities,scopes,to_json(created_at)#>>'{}' AS "createdAt",
        to_json(last_seen_at)#>>'{}' AS "lastSeenAt",
        coalesce(last_seen_at > now()-$1::int*interval '1 second',false) AS online
        FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at`,
      [OFFLINE_AFTER_SECONDS],
    )
  ).rows;
}

/**
 * 建一个任务（本站内部或管理员）；同种类已有排队或进行中的就不再重复建
 * @returns 新建或已有的任务
 */
export async function createJob(
  db: DatabaseQuery,
  input: { kind: string; label: string; params?: Record<string, unknown> },
  requestedBy: string,
) {
  if (!kindPattern.test(input.kind)) throw fail(400, "任务种类不正确");
  const existing = await db.query<WorkerJob>(
    `SELECT ${jobColumns} FROM worker_jobs WHERE kind=$1 AND status IN ('queued','running')
      ORDER BY created_at LIMIT 1`,
    [input.kind],
  );
  if (existing.rows[0]) return { job: existing.rows[0], created: false };
  const job = (
    await db.query<WorkerJob>(
      `INSERT INTO worker_jobs(kind,label,params,requested_by) VALUES($1,$2,$3,$4)
        RETURNING ${jobColumns}`,
      [
        input.kind,
        input.label,
        JSON.stringify(input.params ?? {}),
        requestedBy,
      ],
    )
  ).rows[0]!;
  return { job, created: true };
}

/** 管理员手动建任务：{ kind, label?, params? } */
export async function requestJob(
  db: DatabaseQuery,
  input: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  if (!isRecord(input) || typeof input.kind !== "string")
    throw fail(400, "请指定任务种类");
  return createJob(
    db,
    {
      kind: input.kind,
      label:
        typeof input.label === "string" && input.label.trim()
          ? input.label.trim().slice(0, 60)
          : input.kind,
      params: isRecord(input.params) ? input.params : {},
    },
    actorKey(actor),
  );
}

/** 最近的任务（管理员看），新的在前 */
export async function listJobs(db: DatabaseQuery, actor: Actor, limit = 50) {
  requireAdmin(actor);
  return (
    await db.query<WorkerJob>(
      `SELECT ${jobColumns} FROM worker_jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    )
  ).rows;
}

/** 管理员取消排队中或进行中的任务；已经结束的不动，照原样返回 */
export async function stopJob(pool: Pool, id: string, actor: Actor) {
  requireAdmin(actor);
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这个任务");
  return transaction(pool, async (client) => {
    const stopped = await client.query<{ runId: string | null }>(
      `UPDATE worker_jobs SET status='stopped',finished_at=now()
        WHERE id=$1::bigint AND status IN ('queued','running')
        RETURNING run_id::text AS "runId"`,
      [id],
    );
    const runId = stopped.rows[0]?.runId;
    if (runId) await finishRun(client, runId, {}, null, [], true);
    const job = (
      await client.query<WorkerJob>(
        `SELECT ${jobColumns} FROM worker_jobs WHERE id=$1::bigint`,
        [id],
      )
    ).rows[0];
    if (!job) throw fail(404, "没有这个任务");
    return job;
  });
}

const stoppedError = () => fail(409, "这个任务已被取消", "JOB_LOST");

/** 收任务的结果之前核对：已被取消的不收 */
export async function requireNotStopped(db: DatabaseQuery, id: string) {
  const job = await db.query(
    "SELECT 1 FROM worker_jobs WHERE id=$1::bigint AND status='stopped'",
    [id],
  );
  if (job.rows.length) throw stoppedError();
}

/**
 * 领走后太久没有进度的任务算中断：运行记录标为失败，任务回到队列；领过太多次的直接失败
 */
export async function expireStaleJobs(db: DatabaseQuery) {
  const stale = await db.query<{
    id: string;
    run_id: string | null;
    attempts: number;
  }>(
    `SELECT id::text,run_id::text,attempts FROM worker_jobs
      WHERE status='running' AND heartbeat_at < now()-interval '${STALE_MINUTES} minutes'`,
  );
  for (const job of stale.rows) {
    if (job.run_id)
      await finishRun(db, job.run_id, {}, "工作程序没有响应，任务中断");
    const giveUp = job.attempts >= MAX_ATTEMPTS;
    await db.query(
      `UPDATE worker_jobs SET status=$2,worker=NULL,run_id=NULL,
        error=CASE WHEN $2='failed' THEN '工作程序多次中断' ELSE error END,
        finished_at=CASE WHEN $2='failed' THEN now() ELSE NULL END
        WHERE id=$1::bigint AND status='running'`,
      [job.id, giveUp ? "failed" : "queued"],
    );
  }
}

async function claimOne(db: DatabaseQuery, name: string, kinds: string[]) {
  const claimed = await db.query<WorkerJob>(
    `UPDATE worker_jobs SET status='running',worker=$1,attempts=attempts+1,
        claimed_at=now(),heartbeat_at=now()
      WHERE id=(SELECT id FROM worker_jobs WHERE status='queued' AND kind=ANY($2)
        ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${jobColumns}`,
    [name, kinds],
  );
  const job = claimed.rows[0];
  if (!job) return null;
  const runId = await startRun(db, "job", job.label, job.kind);
  await db.query(
    "UPDATE worker_jobs SET run_id=$2::bigint WHERE id=$1::bigint",
    [job.id, runId],
  );
  return { ...job, runId };
}

/** 领一个心跳里报过种类的任务，队列里没有可领任务就返回 null。 */
export async function claimJob(pool: Pool, actor: Actor) {
  const name = requireWorker(actor);
  const worker = (
    await pool.query<{ capabilities: string[] }>(
      `UPDATE api_keys SET last_seen_at=now() WHERE id=$1 AND last_seen_at IS NOT NULL
        RETURNING capabilities`,
      [name],
    )
  ).rows[0];
  if (!worker) throw fail(409, "请先发送心跳", "WORKER_UNKNOWN");
  if (!worker.capabilities.length) return null;
  await expireStaleJobs(pool);
  // 领取和运行记录一起提交，中间被取消时不会留下一条一直在进行的记录
  return transaction(pool, (client) =>
    claimOne(client, name, worker.capabilities),
  );
}

const numbers = (value: unknown) =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, number] =>
            typeof entry[1] === "number" && Number.isFinite(entry[1]),
        ),
      )
    : {};

/**
 * 报进度或结束：只有领走它的工作程序能报
 * @param input { progress?: {数字}, status?: "done" | "failed", error?, result? }
 */
export async function reportJob(
  db: DatabaseQuery,
  id: string,
  input: unknown,
  actor: Actor,
) {
  const name = requireWorker(actor);
  if (!isRecord(input)) throw fail(400, "格式不正确");
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这个任务");
  const job = (
    await db.query<WorkerJob>(
      `SELECT ${jobColumns} FROM worker_jobs WHERE id=$1::bigint FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!job) throw fail(404, "没有这个任务");
  if (job.status === "stopped" && job.worker === name) throw stoppedError();
  if (job.status !== "running" || job.worker !== name)
    throw fail(409, "这个任务已经不归你执行了", "JOB_LOST");
  const progress = numbers(input.progress);
  if (input.status === "done" || input.status === "failed") {
    const error =
      input.status === "failed"
        ? typeof input.error === "string" && input.error.trim()
          ? input.error.trim().slice(0, 500)
          : "执行失败"
        : null;
    await db.query(
      `UPDATE worker_jobs SET status=$2,error=$3,result=$4,finished_at=now(),heartbeat_at=now()
        WHERE id=$1::bigint`,
      [id, input.status, error, JSON.stringify(input.result ?? null)],
    );
    if (job.runId) await finishRun(db, job.runId, progress, error);
  } else if (input.status !== undefined) {
    throw fail(400, "状态只能是 done 或 failed");
  } else {
    await db.query(
      "UPDATE worker_jobs SET heartbeat_at=now() WHERE id=$1::bigint",
      [id],
    );
    if (job.runId) await updateRun(db, job.runId, progress);
  }
  await db.query("UPDATE api_keys SET last_seen_at=now() WHERE id=$1", [name]);
  return (
    await db.query<WorkerJob>(
      `SELECT ${jobColumns} FROM worker_jobs WHERE id=$1::bigint`,
      [id],
    )
  ).rows[0]!;
}
