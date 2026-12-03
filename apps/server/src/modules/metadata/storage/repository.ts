import type { PoolClient } from "pg";

/**
 * 写入或更新邦邦复核记录（冲突时同时覆盖 reason 与 evidence）
 * @param db 数据库事务客户端
 * @param params [id, reason, evidence] 参数元组
 * @returns 查询结果
 */
export function saveBandoriReview(
  db: PoolClient,
  params: [id: string, reason: string, evidence: unknown],
) {
  return db.query(
    "INSERT INTO metadata_reviews(id,reason,evidence) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET reason=EXCLUDED.reason,evidence=EXCLUDED.evidence",
    params,
  );
}

/**
 * 写入或更新通用元数据复核记录（冲突时仅刷新 evidence）
 * @param db 数据库事务客户端
 * @param params [id, reason, evidence] 参数元组
 * @returns 查询结果
 */
export function saveReview(
  db: PoolClient,
  params: [id: string, reason: string, evidence: unknown],
) {
  return db.query(
    "INSERT INTO metadata_reviews(id,reason,evidence) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET evidence=excluded.evidence",
    params,
  );
}

/**
 * 标记指定元数据实体已以同名 ID 导入主曲库
 * @param db 数据库事务客户端
 * @param params [id] 实体 ID 元组
 * @returns 查询结果
 */
export function markEntityImported(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE metadata_entities SET library_entity_id=$1 WHERE id=$1",
    params,
  );
}

/**
 * 写入或更新元数据企划记录
 * @param db 数据库事务客户端
 * @param params [id, name, source] 企划参数元组
 * @returns 查询结果
 */
export function saveProject(
  db: PoolClient,
  params: [id: string, name: string, source: string],
) {
  return db.query(
    "INSERT INTO metadata_projects(id,name,source) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=excluded.name,source=excluded.source",
    params,
  );
}

/**
 * 写入或更新元数据实体（曲目、演唱者或版本）的源快照数据
 * @param db 数据库事务客户端
 * @param params [id, kind, projectId, data] 实体参数元组
 * @returns 查询结果
 */
export function saveEntity(
  db: PoolClient,
  params: [id: string, kind: string, projectId: string, data: unknown],
) {
  return db.query(
    "INSERT INTO metadata_entities(id,kind,project_id,source_data) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET source_data=excluded.source_data,updated_at=now()",
    params,
  );
}

/**
 * 写入或更新实体对应的外部来源链接与采集时间
 * @param db 数据库事务客户端
 * @param params [id, entityId, sourceId, url, at] 来源参数元组
 * @returns 查询结果
 */
export function saveSource(
  db: PoolClient,
  params: [
    id: string,
    entityId: string,
    sourceId: string,
    url: string,
    at: string,
  ],
) {
  return db.query(
    "INSERT INTO metadata_sources(id,entity_id,source_id,url,collected_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id,entity_id) DO UPDATE SET url=excluded.url,collected_at=excluded.collected_at",
    params,
  );
}

/**
 * 写入或更新版本到曲目的归属关联
 * @param db 数据库事务客户端
 * @param params [versionId, trackId] 关联参数元组
 * @returns 查询结果
 */
export function setVersionTrack(
  db: PoolClient,
  params: [versionId: string, trackId: string],
) {
  return db.query(
    "INSERT INTO metadata_version_tracks(version_id,track_id) VALUES($1,$2) ON CONFLICT(version_id) DO UPDATE SET track_id=excluded.track_id",
    params,
  );
}

/**
 * 清空指定版本已有的演唱者关联，以便按最新快照重建
 * @param db 数据库事务客户端
 * @param params [versionId] 版本 ID 元组
 * @returns 查询结果
 */
export function clearVersionPerformers(
  db: PoolClient,
  params: [versionId: string],
) {
  return db.query(
    "DELETE FROM metadata_version_performers WHERE version_id=$1",
    params,
  );
}

/**
 * 为版本添加一条演唱者关联（已存在时忽略）
 * @param db 数据库事务客户端
 * @param params [versionId, performerId] 关联参数元组
 * @returns 查询结果
 */
export function linkPerformer(
  db: PoolClient,
  params: [versionId: string, performerId: string],
) {
  return db.query(
    "INSERT INTO metadata_version_performers(version_id,performer_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    params,
  );
}
