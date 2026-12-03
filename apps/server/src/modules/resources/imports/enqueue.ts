import type { PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { SourceInput } from "@atlas/bilibili";
import type { ManualSource } from "@/modules/resources/queue/model.js";
import * as importRepository from "./repository.js";

/**
 * 在提交锁保护下复用相同来源的活跃导入任务，或插入新的排队导入任务
 * @param client 已持有队列提交事务锁的数据库连接
 * @param source 导入来源（B 站来源或手动指定链接）
 * @param total 已知的总条目数，未知时为 null
 * @param actor 提交操作的用户身份
 * @returns 复用或新建的导入任务记录
 */
export async function enqueueImport(
  client: PoolClient,
  source: SourceInput | ManualSource,
  total: number | null,
  actor?: Actor | null,
) {
  // 调用方已持有队列提交锁，查询复用与新建插入在同一锁范围内，避免同一来源并发重复入队
  const encoded = JSON.stringify(source);
  const existing = (await importRepository.findActiveImport(client, [encoded]))
    .rows[0];
  if (existing) return existing;
  const job = (
    await importRepository.insertImport(client, [
      randomUUID(),
      encoded,
      JSON.stringify({ page: 1, position: 0 }),
      total,
    ])
  ).rows[0];
  if (actor) {
    await importRepository.writeImportActor(client, [
      job.id,
      JSON.stringify(actor),
    ]);
    await recordActivity(
      client,
      actor,
      source.kind === "manual" ? "import.manual-submit" : "import.submit",
      { jobId: job.id, source },
    );
  }
  return job;
}
