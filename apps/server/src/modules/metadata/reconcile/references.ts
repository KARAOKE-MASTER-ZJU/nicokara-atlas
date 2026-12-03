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
    await remapFavoriteItem(client, from, to);
    await client.query(
      "UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1",
      [from, to],
    );
  }
  await bindSources(client, bindings);
}
