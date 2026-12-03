import type { PoolClient } from "pg";
import type { LibraryData } from "@/modules/library/model.js";
import * as searchRepository from "./repository.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";

/** 比较导入前后的曲目 ID，只给本次新增的歌创建搜索任务。入队与曲库入库共用事务，导入重试不会重复搜同一批歌。 */
export async function queueImportedSongs(
  client: PoolClient,
  before: LibraryData,
  after: LibraryData,
) {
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
    // 这里已锁住曲库，而搜索结果写入的顺序是先锁任务、后锁曲库，因此只插入新任务，避免反向加锁。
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
