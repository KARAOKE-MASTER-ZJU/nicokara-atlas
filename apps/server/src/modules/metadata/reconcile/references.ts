import { remapFavoriteItem } from "@/modules/favorites/repository.js";
import type { PoolClient } from "pg";
import type { LibraryPolicyReport } from "./merge.js";

export interface SourceBinding {
  sourceId: string;
  libraryId: string | null;
}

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

/** 在写曲库的同一事务内清除已删除实体的来源关联，迁移 user_favorites 和元数据表中的旧 ID，再登记本次来源对应的曲库 ID。 */
export async function persistReconciliation(
  client: PoolClient,
  report: LibraryPolicyReport,
  bindings: SourceBinding[],
): Promise<void> {
  const removed = [...report.removedTracks, ...report.removedVersions];
  if (removed.length) {
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=NULL WHERE library_entity_id=ANY($1::text[])",
      [removed],
    );
  }
  for (const { from, to } of report.itemRemaps) {
    await remapFavoriteItem(client, from, to);
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1",
      [from, to],
    );
  }
  await bindSources(client, bindings);
}
