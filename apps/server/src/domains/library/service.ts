import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import * as libraryChanges from "@atlas/shared/rules/library-changes";
import { transaction } from "../../db/database.js";
import type { DatabaseQuery } from "../../db/database.js";
import type { Actor } from "../accounts/model.js";
import { recordActivity } from "../accounts/repository.js";
import { saveHistorySnapshot } from "./history.js";
import { validateLibrary } from "./model.js";
import type { LibraryData, LibraryRow } from "./model.js";
import * as repository from "./repository.js";
import {
  cleanupUnusedLibraryTags,
  enforceRecordingStatus,
  enforceReviewTags,
  enforceUploaderTags,
} from "./tags.js";

export const conflict = () =>
  Object.assign(new Error("云端曲库已有更新，本机修改已保留"), {
    status: 409,
    code: "LIBRARY_CONFLICT",
  });

const recentSnapshots = new WeakMap<
  DatabaseQuery,
  Map<string, { data: LibraryData; bytes: number; at: number }>
>();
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
      Date.now() - item.at < 30 * 60 * 1000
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
  const cached = recentSnapshots.get(pool)?.get(since as string);
  const cachedBase =
    cached && Date.now() - cached.at < 30 * 60 * 1000
      ? { version: since, data: cached.data }
      : null;
  const current = await readLibrary(pool);
  if (!current) return null;
  if (since === current.version)
    return { version: current.version, unchanged: true };
  if (since) {
    const base = cachedBase || (await repository.readArchived(pool, since));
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
  return (await repository.readArchived(pool, version)) || null;
}

export async function saveLibraryChanges(
  pool: Pool,
  changes: unknown,
  {
    compact = false,
    baseVersion,
    actor,
  }: { compact?: boolean; baseVersion?: unknown; actor?: Actor | null } = {},
) {
  if (compact && typeof baseVersion !== "string")
    throw Object.assign(new Error("同步基准版本无效"), { status: 400 });
  try {
    libraryChanges.validate(changes);
  } catch (error) {
    (error as { status: number }).status = 400;
    throw error;
  }

  return transaction(pool, async (client) => {
    const current = await repository.lockLibrary(client);
    if (!current) throw conflict();
    const base = compact
      ? baseVersion === current.version
        ? current
        : await repository.readArchived(client, baseVersion as string)
      : null;
    const respond = (saved: LibraryRow) =>
      base
        ? {
            version: saved.version,
            baseVersion,
            delta: libraryChanges.delta(base.data, saved.data),
          }
        : saved;
    const merged = libraryChanges.apply(current.data, changes);
    if (merged.conflicts.length)
      throw Object.assign(conflict(), { conflicts: merged.conflicts });
    let validated;
    try {
      validated = validateLibrary(merged.data);
    } catch (error) {
      const message = (error as Error).message;
      throw Object.assign(conflict(), {
        message: `关联数据发生变化：${message}`,
        conflicts: [
          { group: "relations", field: null, id: "", reason: message },
        ],
      });
    }
    enforceRecordingStatus(validated);
    enforceUploaderTags(validated, current.data);
    enforceReviewTags(validated, current.data);
    cleanupUnusedLibraryTags(validated);
    if (libraryChanges.equal(validated, current.data)) return respond(current);
    const version = randomUUID();
    await saveHistorySnapshot(client, current.version, current.data);
    const saved = await repository.updateLibrary(
      client,
      validated,
      version,
      current.version,
    );
    if (!saved) throw conflict();
    await recordActivity(client, actor, "library.edit", {
      version,
      previousVersion: current.version,
      changes: libraryChanges.diff(current.data, validated),
    });
    return respond(saved);
  });
}

export async function saveLibrary(
  pool: Pool,
  data: unknown,
  expectedVersion: unknown,
  actor?: Actor | null,
) {
  if (
    expectedVersion === undefined ||
    (expectedVersion !== null && typeof expectedVersion !== "string")
  )
    throw Object.assign(new Error("尚未读取云端版本，不能保存"), {
      status: 400,
    });

  let validated;
  try {
    validated = validateLibrary(data);
  } catch (error) {
    (error as { status: number }).status = 400;
    throw error;
  }
  enforceRecordingStatus(validated);
  cleanupUnusedLibraryTags(validated);
  const version = randomUUID();

  return transaction(pool, async (client) => {
    let saved: LibraryRow | undefined;
    let previous: LibraryData = {
      tags: [],
      tracks: [],
      versions: [],
      videos: [],
    };
    if (expectedVersion === null) {
      enforceUploaderTags(validated);
      enforceReviewTags(validated, null);
      saved = await repository.insertLibrary(client, validated, version);
    } else {
      // Row locking plus an exact version predicate prevents both concurrent writers from succeeding.
      const current = await repository.lockLibrary(client);
      if (current?.version !== expectedVersion) throw conflict();
      previous = current.data;
      enforceUploaderTags(validated, current.data);
      enforceReviewTags(validated, current.data);
      await saveHistorySnapshot(client, expectedVersion, current.data);
      saved = await repository.updateLibrary(
        client,
        validated,
        version,
        expectedVersion,
      );
    }
    if (!saved) throw conflict();
    await recordActivity(client, actor, "library.save", {
      version,
      previousVersion: expectedVersion,
      changes: libraryChanges.diff(previous, validated),
    });
    return saved;
  });
}
