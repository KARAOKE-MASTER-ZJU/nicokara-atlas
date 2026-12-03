import type { PoolClient } from "pg";
import type { LibraryData } from "@/modules/library/model.js";
import * as searchRepository from "./repository.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";

/**
 * 在元数据导入事务内为本次新增的歌曲批量创建后台搜索任务
 * @param client 已持有曲库行锁的事务数据库连接
 * @param before 导入前的曲库数据
 * @param after 导入后的曲库数据
 * @returns 新增歌曲数及创建的搜索任务 ID 列表
 */
export async function queueImportedSongs(
  client: PoolClient,
  before: LibraryData,
  after: LibraryData,
) {
  // 对比导入前后曲目 ID，只筛选本次新增歌曲，确保导入重试不会重复搜索老歌
  const existing = new Set(before.tracks.map((track) => track.id));
  const ids = after.tracks
    .filter((track) => !existing.has(track.id))
    .map((track) => track.id);
  const jobIds = [];
  const actor = {
    id: "metadata-import",
    username: "数据库更新",
    kind: "system",
  };
  for (let start = 0; start < ids.length; start += 10000) {
    const chunk = ids.slice(start, start + 10000);
    // 调用方已持有曲库行锁，而搜索写结果遵循“先锁任务行、再锁曲库行”的顺序；
    // 因此这里仅插入新任务行而不锁现有任务，避免反向加锁引发死锁
    const job = (
      await searchRepository.queueNewMetadataSongs(client, [
        randomUUID(),
        JSON.stringify(chunk),
        JSON.stringify(actor),
        JSON.stringify(Object.fromEntries(chunk.map((id) => [id, actor]))),
      ])
    ).rows[0];
    await recordActivity(client, actor, "search.submit", {
      jobId: job.id,
      trackIds: chunk,
    });
    jobIds.push(job.id);
  }
  return { songs: ids.length, jobIds: [...new Set(jobIds)] };
}
