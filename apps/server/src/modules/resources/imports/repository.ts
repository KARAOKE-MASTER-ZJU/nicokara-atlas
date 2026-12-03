import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { BilibiliPart, BilibiliVideo } from "@atlas/bilibili";
import type { ImportJob } from "@/modules/resources/queue/model.js";

import type { ReviewStatus } from "./attribution.js";

// 数据库中的人工核对记录行
export interface ImportReview {
  status: ReviewStatus;
  job_id: string;
  payload: { item: BilibiliVideo; part: BilibiliPart };
}

// 待核对列表接口返回的精简条目结构
export interface ReviewListEntry {
  id: string;
  payload: ImportReview["payload"];
  created_at: Date;
}

// 增量导入指纹去重表与跳过计数字段建表语句
export const incrementalImportSchema = `CREATE TABLE IF NOT EXISTS resource_import_seen (
 source_key text NOT NULL,bvid text NOT NULL,fingerprint text NOT NULL,
 processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(source_key,bvid));
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS skipped integer NOT NULL DEFAULT 0;`;

// 导入任务扩展列与人工核对队列建表语句
export const importJobSchema =
  incrementalImportSchema +
  `
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS job_type text NOT NULL DEFAULT 'search';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS source jsonb;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS cursor jsonb NOT NULL DEFAULT '{}';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS total integer;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS pending integer NOT NULL DEFAULT 0;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS filtered integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS resource_import_reviews (
 id text PRIMARY KEY, job_id text, status text NOT NULL DEFAULT 'pending',
 payload jsonb NOT NULL, track_id text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS pending_resource_import_reviews ON resource_import_reviews(created_at,id) WHERE status='pending';`;

/**
 * 查找同一来源下已存在的活跃导入任务，用于避免重复入队
 * @param db 事务内的数据库连接
 * @param params 序列化后的来源 JSON 参数元组
 * @returns 匹配的活跃导入任务查询结果
 */
export function findActiveImport(db: PoolClient, params: [source: string]) {
  return db.query<ImportJob>(
    "SELECT * FROM resource_search_jobs WHERE job_type='import' AND source=$1::jsonb AND status IN ('queued','running','paused') ORDER BY created_at,id LIMIT 1",
    params,
  );
}

/**
 * 插入一条新的排队导入任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID、来源 JSON、初始游标 JSON、已知总数参数元组
 * @returns 新插入的导入任务查询结果
 */
export function insertImport(
  db: PoolClient,
  params: [id: string, source: string, cursor: string, total: number | null],
) {
  return db.query<ImportJob>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,job_type,source,cursor,total,resource_track_ids,created_at) VALUES($1,'queued','[]','import',$2,$3,$4,'[]',clock_timestamp()) RETURNING *",
    params,
  );
}

/**
 * 为导入任务写入提交者信息
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与提交者 JSON 参数元组
 */
export function writeImportActor(
  db: PoolClient,
  params: [id: string, actor: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET actor=$2 WHERE id=$1",
    params,
  );
}

/**
 * 查询指定分 P 标识在人工核对表中的当前处理状态
 * @param db 事务内的数据库连接
 * @param params 分 P 标识参数元组
 * @returns 状态查询结果
 */
export function readReviewStatus(db: PoolClient, params: [id: string]) {
  return db.query<{ status: ImportReview["status"] }>(
    "SELECT status FROM resource_import_reviews WHERE id=$1",
    params,
  );
}

/**
 * 插入新的待人工核对记录；若开启 reopen 且原记录已解决，则重新打开为待核对
 * @param db 事务内的数据库连接
 * @param params 分 P 标识、任务 ID、载荷 JSON、是否重开已解决记录参数元组
 * @returns 实际写入或重开的记录 ID 查询结果
 */
export function upsertReview(
  db: PoolClient,
  params: [id: string, jobId: string, payload: string, reopen: boolean],
) {
  return db.query<{ id: string }>(
    "INSERT INTO resource_import_reviews(id,job_id,payload) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload,status='pending',track_id=NULL,updated_at=now() WHERE $4::boolean AND resource_import_reviews.status='resolved' RETURNING id",
    params,
  );
}

/**
 * 统计当前待人工核对的记录总数
 * @param db 数据库查询对象
 * @returns 计数查询结果
 */
export function countPendingReviews(db: DatabaseQuery) {
  return db.query<{ count: string }>(
    "SELECT count(*) AS count FROM resource_import_reviews WHERE status='pending'",
  );
}

/**
 * 按创建时间升序分页读取待人工核对记录（每页 30 条）
 * @param db 数据库查询对象
 * @param params 分页偏移量参数元组
 * @returns 待核对条目查询结果
 */
export function listPendingReviews(
  db: DatabaseQuery,
  params: [offset: number],
) {
  return db.query<ReviewListEntry>(
    "SELECT id,payload,created_at FROM resource_import_reviews WHERE status='pending' ORDER BY created_at,id LIMIT 30 OFFSET $1",
    params,
  );
}

/**
 * 在人工核对事务中行锁目标核对记录，防止并发重复提交
 * @param db 事务内的数据库连接
 * @param params 核对记录 ID 参数元组
 * @returns 加行锁后的核对记录查询结果
 */
export function lockReview(db: PoolClient, params: [id: string]) {
  return db.query<ImportReview>(
    "SELECT * FROM resource_import_reviews WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 更新人工核对记录的最终状态及关联的歌曲 ID
 * @param db 事务内的数据库连接
 * @param params 核对记录 ID、最终状态、歌曲 ID 参数元组
 */
export function resolveReview(
  db: PoolClient,
  params: [id: string, status: ImportReview["status"], trackId: string | null],
) {
  return db.query(
    "UPDATE resource_import_reviews SET status=$2,track_id=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 保存导入任务当前页的条目快照与已知总数
 * @param db 数据库查询对象
 * @param params 任务 ID、页游标 JSON、总条目数参数元组
 */
export function setPage(
  db: DatabaseQuery,
  params: [id: string, cursor: string, total: number | null | undefined],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,total=$3,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 将运行中的导入任务标记为已完成并清空标题与错误记录
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 */
export function completeImport(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET status='completed',current_title=NULL,failures='[]',updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 翻页时更新导入任务的下一页游标
 * @param db 数据库查询对象
 * @param params 任务 ID 与新游标 JSON 参数元组
 */
export function setCursor(
  db: DatabaseQuery,
  params: [id: string, cursor: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 读取指定来源与 BV 号上次处理时保存的增量指纹
 * @param db 数据库查询对象
 * @param params 来源键与 BV 号参数元组
 * @returns 指纹查询结果
 */
export function readFingerprint(
  db: DatabaseQuery,
  params: [sourceKey: string, bvid: string | undefined],
) {
  return db.query<{ fingerprint: string }>(
    "SELECT fingerprint FROM resource_import_seen WHERE source_key=$1 AND bvid=$2",
    params,
  );
}

/**
 * 写入或更新某来源下指定视频的处理指纹，用于后续增量导入跳过未变更投稿
 * @param db 事务内的数据库连接
 * @param params 来源键、BV 号、指纹哈希参数元组
 */
export function saveFingerprint(
  db: PoolClient,
  params: [
    sourceKey: string,
    bvid: string | undefined,
    fingerprint: string | null,
  ],
) {
  return db.query(
    "INSERT INTO resource_import_seen(source_key,bvid,fingerprint) VALUES($1,$2,$3) ON CONFLICT(source_key,bvid) DO UPDATE SET fingerprint=excluded.fingerprint,processed_at=now()",
    params,
  );
}

/**
 * 累加导入任务的增量跳过计数
 * @param db 事务内的数据库连接
 * @param params 任务 ID 参数元组
 */
export function markSkipped(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET skipped=skipped+1 WHERE id=$1",
    params,
  );
}

/**
 * 提交单个导入条目的页内游标推进与统计增量，并清除历史错误记录
 * @param db 事务内的数据库连接
 * @param params 任务 ID、更新后游标 JSON、新增数、待核对数、筛除数参数元组
 */
export function completeItem(
  db: PoolClient,
  params: [
    id: string,
    cursor: string,
    added: number,
    pending: number,
    filtered: number,
  ],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,completed=completed+1,added=added+$3,pending=pending+$4,filtered=filtered+$5,failures='[]',updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 来源本身不存在时直接将导入任务置为失败终态
 * @param db 数据库查询对象
 * @param params 任务 ID 与错误详情 JSON 参数元组
 */
export function failMissingSource(
  db: DatabaseQuery,
  params: [id: string, failures: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET status='failed',retry_not_before=NULL,current_title=NULL,failures=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 暂停导入任务并记录错误信息与可选的自动恢复时间
 * @param db 数据库查询对象
 * @param params 任务 ID、自动恢复时间（可为 null）、错误详情 JSON 参数元组
 */
export function pauseImport(
  db: DatabaseQuery,
  params: [id: string, until: string | null, failures: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET status='paused',retry_not_before=$2,failures=$3,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}
