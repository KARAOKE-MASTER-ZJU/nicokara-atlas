import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { canManage, fail, isRecord } from "@/modules/catalog/model.js";

/** 订阅与失效检查的可调设置（管理员在订阅页修改） */
export interface MaintenanceSettings {
  // 每隔几次订阅扫描做一次完整扫描（读完整个来源列表）
  fullScanEvery: number;
  // 资源多久没被确认过就算到期、需要复查（小时）
  recheckHours: number;
  // 多久跑一次失效检查（小时）；每次把到期的资源查完
  checkIntervalHours: number;
}

export const defaultSettings: MaintenanceSettings = {
  fullScanEvery: 5,
  recheckHours: 168,
  checkIntervalHours: 24,
};

// 和入队在同一条 SQL 中读取扫描频率。领取时保留 queued_full，受限后续扫沿用原模式。
export const queuedFullSql = `CASE
  WHEN cursor ? 'resume' THEN queued_full
  WHEN cursor ? 'retryFull' OR (running_since IS NOT NULL AND queued_full) THEN true
  WHEN kind IN ('uploader','favorite') AND cursor @> '{"complete":true}'
    THEN coalesce((cursor->>'sinceFull')::int,0)+1 >= coalesce(
      (SELECT (value->>'fullScanEvery')::int FROM app_settings WHERE key='maintenance'),
      ${defaultSettings.fullScanEvery})
  ELSE true END`;

/** 失效检查的运行状态，跨多轮延续 */
export interface AvailabilityStatus {
  // 本次检查开始时间；为空表示没有进行中的检查
  runningSince: string | null;
  // 上次完整查完的时间
  lastFinishedAt: string | null;
  // 连续查不清（通常是被风控）而暂停，到这个时间之前不继续
  pausedUntil: string | null;
  // 本次（或上次）检查的累计数字：检查的分 P、状态变化的分 P、查不清的视频、
  // 顺带补收的新分 P
  checked: number;
  changed: number;
  unknown: number;
  created: number;
  // 旧版开始的检查没有这项计数
  reviewing?: number;
  // 本次检查开始时到期的视频数与已处理的视频数（状态页的进度条）
  due: number;
  processed: number;
  // 状态页里对应的运行记录
  runId: string | null;
}

export const emptyStatus: AvailabilityStatus = {
  runningSince: null,
  lastFinishedAt: null,
  pausedUntil: null,
  checked: 0,
  changed: 0,
  unknown: 0,
  created: 0,
  due: 0,
  processed: 0,
  runId: null,
};

const ranges: Record<keyof MaintenanceSettings, [number, number, string]> = {
  fullScanEvery: [1, 100, "完整扫描频率为每 1–100 次扫描一次"],
  recheckHours: [1, 8760, "失效复查间隔为 1–8760 小时"],
  checkIntervalHours: [1, 720, "失效检查运行间隔为 1–720 小时"],
};

async function readKey<T extends object>(
  db: DatabaseQuery,
  key: string,
  fallback: T,
) {
  const result = await db.query<{ value: Partial<T> }>(
    "SELECT value FROM app_settings WHERE key=$1",
    [key],
  );
  return { ...fallback, ...(result.rows[0]?.value ?? {}) } as T;
}

async function writeKey(db: DatabaseQuery, key: string, value: object) {
  await db.query(
    `INSERT INTO app_settings(key,value) VALUES($1,$2)
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`,
    [key, JSON.stringify(value)],
  );
}

export const readSettings = (db: DatabaseQuery) =>
  readKey(db, "maintenance", defaultSettings);
export const readStatus = (db: DatabaseQuery) =>
  readKey(db, "availability-status", emptyStatus);
export const writeStatus = (db: DatabaseQuery, status: AvailabilityStatus) =>
  writeKey(db, "availability-status", status);

function requireAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以修改维护设置", "REVIEW_FORBIDDEN");
}

/** 设置与状态，供订阅页显示 */
export async function readMaintenance(pool: Pool, actor: Actor) {
  requireAdmin(actor);
  const [settings, status] = await Promise.all([
    readSettings(pool),
    readStatus(pool),
  ]);
  return { settings, status };
}

/** 修改设置：只改请求里出现的项 */
export async function updateSettings(pool: Pool, input: unknown, actor: Actor) {
  requireAdmin(actor);
  if (!isRecord(input)) throw fail(400, "设置格式不正确");
  const next = { ...(await readSettings(pool)) };
  for (const [key, value] of Object.entries(input)) {
    const range = ranges[key as keyof MaintenanceSettings];
    if (!range) throw fail(400, "不支持的设置：" + key);
    if (
      !Number.isInteger(value) ||
      (value as number) < range[0] ||
      (value as number) > range[1]
    )
      throw fail(400, range[2]);
    next[key as keyof MaintenanceSettings] = value as number;
  }
  await writeKey(pool, "maintenance", next);
  return readMaintenance(pool, actor);
}
