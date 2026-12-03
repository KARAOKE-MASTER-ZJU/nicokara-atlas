import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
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

/** 锁住当前曲库。调用方预先读过快照时，先在锁内核对版本，版本一致即可复用，发生变化就重读。 */
export async function requireLockedLibrary(
  client: PoolClient,
  snapshot?: LibraryRow,
): Promise<LibraryRow> {
  if (snapshot) {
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

/** 用前台编辑所依据的修订号更新曲库。归档和条件写入共用一个事务，版本不匹配时由调用方报冲突并回滚。 */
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

/** 用调用方已经锁定的曲库行写回结果，返回新修订号。沿用这条连接，任务进度或来源记录才能和曲库一起提交。 */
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
