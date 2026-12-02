import * as libraryChanges from "@atlas/shared/rules/library-changes";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { LibraryData, LibraryRow } from "./model.js";
import { readArchived } from "./history.js";
import * as repository from "./repository.js";

const recentSnapshots = new WeakMap<
  DatabaseQuery,
  Map<string, { data: LibraryData; bytes: number; at: number }>
>();
const snapshotMaxAgeMs = 30 * 60 * 1000;
const snapshotCacheMaxBytes = 32 * 1024 * 1024;

function rememberSnapshot(pool: DatabaseQuery, row: LibraryRow | null) {
  if (!row?.data) return;
  let cache = recentSnapshots.get(pool);
  if (!cache) {
    cache = new Map();
    recentSnapshots.set(pool, cache);
  }
  if (cache.has(row.version)) return;
  const bytes = Buffer.byteLength(JSON.stringify(row.data));
  if (bytes > snapshotCacheMaxBytes) return;
  cache.set(row.version, {
    data: structuredClone(row.data),
    bytes,
    at: Date.now(),
  });
  let total = [...cache.values()].reduce((n, item) => n + item.bytes, 0);
  for (const [version, item] of cache) {
    if (
      total <= snapshotCacheMaxBytes &&
      cache.size <= 3 &&
      Date.now() - item.at < snapshotMaxAgeMs
    )
      break;
    cache.delete(version);
    total -= item.bytes;
  }
}

export async function readLibrary(pool: DatabaseQuery) {
  const row = await repository.readCurrent(pool);
  rememberSnapshot(pool, row);
  return row;
}

export async function readLibraryUpdate(
  pool: DatabaseQuery,
  since: string | null,
) {
  // A version-only read avoids detoasting and serializing the entire JSONB value.
  const head = await repository.readVersion(pool);
  if (!head) return null;
  if (since === head.version) return { version: head.version, unchanged: true };
  const cached = since ? recentSnapshots.get(pool)?.get(since) : undefined;
  const cachedBase =
    cached && Date.now() - cached.at < snapshotMaxAgeMs
      ? { version: since, data: cached.data }
      : null;
  const current = await readLibrary(pool);
  if (!current) return null;
  if (since === current.version)
    return { version: current.version, unchanged: true };
  if (since) {
    const base = cachedBase ?? (await readArchived(pool, since));
    if (base) {
      const update = {
        version: current.version,
        baseVersion: since,
        delta: libraryChanges.delta(base.data, current.data),
      };
      // A large replacement is more efficient as a full snapshot.
      if (JSON.stringify(update).length < JSON.stringify(current).length)
        return update;
    }
  }
  return current;
}

export async function readLibraryVersion(
  pool: DatabaseQuery,
  version: string | null,
) {
  const current = await readLibrary(pool);
  if (current?.version === version) return current;
  return (await readArchived(pool, version)) || null;
}
