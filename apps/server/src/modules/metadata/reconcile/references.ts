import { remapFavoriteItem } from "@/modules/favorites/repository.js";
import type { PoolClient } from "pg";
import type { LibraryPolicyReport } from "./merge.js";

// 元数据来源实体 ID 与主曲库实体 ID 的绑定关系
export interface SourceBinding {
  sourceId: string;
  libraryId: string | null;
}

/**
 * 批量更新 metadata_entities 表中来源实体指向的曲库实体 ID
 * @param client 当前事务数据库连接
 * @param bindings 来源与曲库 ID 绑定列表
 */
export async function bindSources(
  client: PoolClient,
  bindings: SourceBinding[],
): Promise<void> {
  for (const { sourceId, libraryId } of bindings) {
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1",
      [sourceId, libraryId],
    );
  }
}

/**
 * 在写曲库的同一事务内持久化对账变更：清空已删实体的绑定、迁移收藏与元数据表的旧 ID、写入新绑定
 * @param client 当前事务数据库连接
 * @param report 本次对账产生的删除与 ID 迁移报告
 * @param bindings 本次需要落库的来源绑定列表
 */
export async function persistReconciliation(
  client: PoolClient,
  report: LibraryPolicyReport,
  bindings: SourceBinding[],
): Promise<void> {
  // 清除已删除曲目/版本在 metadata_entities 中的曲库关联
  const removed = [...report.removedTracks, ...report.removedVersions];
  if (removed.length) {
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=NULL WHERE library_entity_id=ANY($1::text[])",
      [removed],
    );
  }
  // 将被合并实体的用户收藏和元数据引用统一迁移到保留的新 ID
  for (const { from, to } of report.itemRemaps) {
    await remapFavoriteItem(client, from, to);
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1",
      [from, to],
    );
  }
  // 回写本次同步产生的来源绑定关系
  await bindSources(client, bindings);
}
