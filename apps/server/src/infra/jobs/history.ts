import type { DatabaseQuery } from "@/infra/db/database.js";

// 各类后台任务对应的数据库表名映射
const taskTables = {
  resource: "resource_search_jobs",
  check: "resource_check_jobs",
  vocal: "vocal_jobs",
} as const;
// 支持清理历史记录的任务类型
export type TaskKind = keyof typeof taskTables;

/**
 * 批量删除已结束的后台任务记录，并保护仍在排队、运行或暂停中的任务不被误删
 * @param pool 数据库查询对象
 * @param kind 任务类型（resource / check / vocal）
 * @param ids 待删除的任务 ID 列表（最多 5000 条）
 * @returns 删除结果，包含成功删除的 ID 列表和受保护未删的 ID 列表
 */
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
  // 通过原子状态条件限制仅删除终态任务，避免过期清理请求误删已恢复运行的任务；重复提交已删除 ID 保持幂等
  const eligible =
    kind === "resource"
      ? "'completed','cancelled','failed'"
      : "'completed','cancelled'";
  const result = await pool.query<{ id: string }>(
    `DELETE FROM ${table} WHERE id=ANY($1::text[]) AND status IN (${eligible}) RETURNING id`,
    [[...new Set<string>(ids)]],
  );
  // 查出请求中仍处于活跃状态的任务 ID，反馈给前端保留展示
  const protectedTasks = await pool.query<{ id: string }>(
    `SELECT id FROM ${table} WHERE id=ANY($1::text[]) AND status IN ('queued','running','paused')`,
    [ids],
  );
  return {
    success: true,
    deletedIds: result.rows.map((row) => row.id), // 实际删除的终态任务 ID
    protectedIds: protectedTasks.rows.map((row) => row.id), // 因仍在活跃中而跳过删除的任务 ID
  };
}
