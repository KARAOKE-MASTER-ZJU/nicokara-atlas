import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import { archiveBackgroundSnapshot, archiveManualSnapshot } from "./history.js";
import type { LibraryData, LibraryRow } from "./model.js";

export async function readCurrent(
  db: DatabaseQuery,
): Promise<LibraryRow | null> {
  const result = await db.query<LibraryRow>(
    "SELECT data, version FROM library_state WHERE id = 'main'",
  );
  return result.rows[0] ?? null;
}

export async function readLibraryData(
  db: DatabaseQuery,
): Promise<LibraryData | undefined> {
  const result = await db.query<{ data: LibraryData }>(
    "SELECT data FROM library_state WHERE id='main'",
  );
  return result.rows[0]?.data;
}

export async function readVersion(db: DatabaseQuery) {
  const result = await db.query<{ version: string }>(
    "SELECT version FROM library_state WHERE id = 'main'",
  );
  return result.rows[0];
}

export async function lockLibrary(
  client: PoolClient,
): Promise<LibraryRow | undefined> {
  const result = await client.query<LibraryRow>(
    "SELECT data, version FROM library_state WHERE id = 'main' FOR UPDATE",
  );
  return result.rows[0];
}

export async function requireLockedLibrary(
  client: PoolClient,
  snapshot?: LibraryRow,
): Promise<LibraryRow> {
  if (snapshot) {
    // Importers can match a video before locking the library. Reuse that snapshot
    // only after locking its version; this avoids reading the full JSON twice.
    const locked = await client.query<{ version: string }>(
      "SELECT version FROM library_state WHERE id = 'main' FOR UPDATE",
    );
    if (!locked.rows[0]) throw new Error("Missing main library");
    if (locked.rows[0].version === snapshot.version) return snapshot;
  }
  const row = await lockLibrary(client);
  if (!row) throw new Error("Missing main library");
  return row;
}

export async function insertLibrary(
  client: PoolClient,
  data: LibraryData,
  version: string,
): Promise<LibraryRow | undefined> {
  const result = await client.query<LibraryRow>(
    "INSERT INTO library_state(id, data, version) VALUES ('main', $1, $2) ON CONFLICT DO NOTHING RETURNING data, version",
    [data, version],
  );
  return result.rows[0];
}

// A foreground edit has a version supplied or resolved by the caller. Keep the
// snapshot and the conditional write in the same transaction so a 409 undoes both.
export async function replaceLibraryAtVersion(
  client: PoolClient,
  current: LibraryRow,
  data: LibraryData,
  version: string,
): Promise<LibraryRow | undefined> {
  await archiveManualSnapshot(client, current);
  const result = await client.query<LibraryRow>(
    "UPDATE library_state SET data = $1, version = $2 WHERE id = 'main' AND version = $3 RETURNING data, version",
    [data, version, current.version],
  );
  return result.rows[0];
}

// The caller has already read the current row FOR UPDATE on this client.
// Reopening a transaction here would lose that lock and separate the write from its other effects.
export async function replaceLockedLibrary(
  client: PoolClient,
  current: LibraryRow,
  data: LibraryData,
  { background = true } = {},
): Promise<string> {
  if (background) {
    await archiveBackgroundSnapshot(client, current.version);
  } else {
    await archiveManualSnapshot(client, current);
  }
  const version = randomUUID();
  await client.query(
    "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
    [data, version],
  );
  return version;
}
