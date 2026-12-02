import type { Pool, PoolClient } from "pg";
import { transaction } from "../../db/database.js";
import { deleteOldHistory, insertHistorySnapshot } from "./repository.js";

export const historyPolicy = {
  maxSnapshots: 100,
  maxBytes: 256 * 1024 * 1024,
  backgroundIntervalSeconds: 600,
};

// Writers already hold the main library row lock. Use the database clock so
// background throttling also works across workers and process restarts.
export function saveHistorySnapshot(
  client: PoolClient,
  version: string,
  data: unknown,
  { background = false } = {},
) {
  return insertHistorySnapshot(
    client,
    version,
    data,
    background,
    historyPolicy.backgroundIntervalSeconds,
  );
}

export function pruneHistory(pool: Pool) {
  return transaction(pool, (client) =>
    deleteOldHistory(
      client,
      historyPolicy.maxSnapshots,
      historyPolicy.maxBytes,
    ),
  );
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
