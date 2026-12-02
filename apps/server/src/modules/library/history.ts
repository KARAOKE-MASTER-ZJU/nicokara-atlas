import type { Pool, PoolClient } from "pg";
import { transaction } from "../../infra/db/database.js";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { LibraryRow } from "./model.js";

export const historyPolicy = {
  maxSnapshots: 100,
  maxBytes: 256 * 1024 * 1024,
  backgroundIntervalSeconds: 600,
};

export const historySchema = `CREATE INDEX IF NOT EXISTS library_history_saved_at ON library_history(saved_at DESC,version);`;

export async function readArchived(
  db: DatabaseQuery,
  version: string | null,
): Promise<LibraryRow | undefined> {
  return (
    await db.query<LibraryRow>(
      "SELECT data, version FROM library_history WHERE version = $1",
      [version],
    )
  ).rows[0];
}

export async function archiveManualSnapshot(
  client: PoolClient,
  current: LibraryRow,
): Promise<void> {
  await client.query(
    "INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [current.version, current.data],
  );
}

// The writer holds the current row lock. Copy the JSON in PostgreSQL so a large
// snapshot is not re-serialized; the database clock throttles history across processes.
export async function archiveBackgroundSnapshot(
  client: PoolClient,
  version: string,
): Promise<void> {
  await client.query(
    `INSERT INTO library_history(version,data)
     SELECT version,data FROM library_state WHERE id='main' AND version=$1
     AND NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at>now()-($2*interval '1 second'))
     ON CONFLICT DO NOTHING`,
    [version, historyPolicy.backgroundIntervalSeconds],
  );
}

export async function pruneHistory(pool: Pool) {
  return transaction(pool, async (client) => {
    // Retention is best effort; parallel API and worker processes need only one pruner.
    await client.query("SET LOCAL statement_timeout = '30s'");
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(742916) AS locked",
    );
    if (!lock.rows[0]?.locked) return 0;
    const result = await client.query(
      `WITH ranked AS (
      SELECT version,row_number() OVER (ORDER BY saved_at DESC,version) AS position,
      sum(pg_column_size(data)::bigint) OVER (ORDER BY saved_at DESC,version ROWS UNBOUNDED PRECEDING) AS bytes
      FROM library_history
    ) DELETE FROM library_history h USING ranked r WHERE h.version=r.version
      AND r.position>1 AND (r.position>$1 OR r.bytes>$2)`,
      [historyPolicy.maxSnapshots, historyPolicy.maxBytes],
    );
    return result.rowCount;
  });
}

export function startHistoryRetention(
  pool: Pool,
  {
    intervalMs = 60000,
    onError = (error: unknown) =>
      console.warn("History retention:", (error as Error).message),
  } = {},
) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await pruneHistory(pool);
    } catch (error) {
      onError(error);
    } finally {
      busy = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return timer;
}
