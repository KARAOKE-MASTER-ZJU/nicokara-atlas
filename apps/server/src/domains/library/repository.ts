import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../db/database.js";
import type { LibraryData, LibraryRow } from "./model.js";

export async function readCurrent(
  db: DatabaseQuery,
): Promise<LibraryRow | null> {
  return (
    (
      await db.query<LibraryRow>(
        "SELECT data, version FROM library_state WHERE id = 'main'",
      )
    ).rows[0] || null
  );
}

export async function readVersion(db: DatabaseQuery) {
  return (
    await db.query<{ version: string }>(
      "SELECT version FROM library_state WHERE id = 'main'",
    )
  ).rows[0];
}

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

export async function lockLibrary(
  client: PoolClient,
): Promise<LibraryRow | undefined> {
  return (
    await client.query<LibraryRow>(
      "SELECT data, version FROM library_state WHERE id = 'main' FOR UPDATE",
    )
  ).rows[0];
}

export async function insertLibrary(
  client: PoolClient,
  data: LibraryData,
  version: string,
): Promise<LibraryRow | undefined> {
  return (
    await client.query<LibraryRow>(
      "INSERT INTO library_state(id, data, version) VALUES ('main', $1, $2) ON CONFLICT DO NOTHING RETURNING data, version",
      [data, version],
    )
  ).rows[0];
}

export async function updateLibrary(
  client: PoolClient,
  data: LibraryData,
  version: string,
  previous: string,
): Promise<LibraryRow | undefined> {
  return (
    await client.query<LibraryRow>(
      "UPDATE library_state SET data = $1, version = $2 WHERE id = 'main' AND version = $3 RETURNING data, version",
      [data, version, previous],
    )
  ).rows[0];
}

export const historySchema = `CREATE INDEX IF NOT EXISTS library_history_saved_at ON library_history(saved_at DESC,version);`;

export async function insertHistorySnapshot(
  client: PoolClient,
  version: string,
  data: unknown,
  background: boolean,
  intervalSeconds: number,
) {
  const result = background
    ? await client.query(
        `INSERT INTO library_history(version,data) SELECT $1,$2::jsonb
        WHERE NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at > now() - ($3 * interval '1 second'))
        ON CONFLICT DO NOTHING`,
        [version, data, intervalSeconds],
      )
    : await client.query(
        "INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [version, data],
      );
  return (result.rowCount ?? 0) > 0;
}

export async function deleteOldHistory(
  client: PoolClient,
  maxSnapshots: number,
  maxBytes: number,
) {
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
    [maxSnapshots, maxBytes],
  );
  return result.rowCount;
}
