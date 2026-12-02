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

// Use the caller's library transaction. Publishing a new canonical ID without
// moving its references would leave favorites and source evidence pointing at the old ID.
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
    // Both items can already be favorites. Copy first to retain the existing
    // target and preserve the original timestamp when a new row is needed.
    await client.query(
      `INSERT INTO user_favorites (profile_id, item_id, created_at)
       SELECT profile_id, $2, created_at
       FROM user_favorites
       WHERE item_id = $1
       ON CONFLICT DO NOTHING`,
      [from, to],
    );
    await client.query("DELETE FROM user_favorites WHERE item_id=$1", [from]);
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1",
      [from, to],
    );
  }
  await bindSources(client, bindings);
}
