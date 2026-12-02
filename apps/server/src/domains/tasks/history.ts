import type { DatabaseQuery } from "../../db/database.js";
import { deleteFinished, readProtected, taskTables } from "./repository.js";
import type { TaskKind } from "./repository.js";

export async function deleteFinishedTasks(
  pool: DatabaseQuery,
  kind: TaskKind,
  ids: unknown,
) {
  const table = taskTables[kind];
  if (
    !table ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 5000 ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 200)
  )
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  // Atomic status predicate prevents a stale close request from deleting work
  // that has been resumed. Missing/deleted IDs are safe to submit again.
  const result = await deleteFinished(pool, kind, table, [
    ...new Set<string>(ids),
  ]);
  const protectedTasks = await readProtected(pool, table, ids as string[]);
  return {
    success: true,
    deletedIds: result.rows.map((row) => row.id),
    protectedIds: protectedTasks.rows.map((row) => row.id),
  };
}
