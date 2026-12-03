import type { LibraryData, LibraryRow } from "@/modules/library/model.js";
import type { PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { validateLibrary } from "@/modules/library/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import {
  enforceRecordingStatus,
  enforceUploaderTags,
} from "@/modules/library/tags.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 补齐派生标签、校验曲库并将导入变更写回已加锁的曲库行，同时记录新增曲目与资源日志
 * @param client 已持有曲库行锁的事务数据库连接
 * @param row 变更前的曲库原始行
 * @param data 变更后的曲库数据
 * @param actor 触发本次导入的操作者
 * @param jobId 关联的导入任务 ID
 * @param options 可选配置，`background` 标记是否属于后台自动写入
 */
export async function saveImportedLibrary(
  client: PoolClient,
  row: LibraryRow,
  data: LibraryData,
  actor: Actor | null,
  jobId: string,
  { background = true } = {},
) {
  // 写入前统一同步 UP 主标签与歌曲收录状态，并校验整体曲库数据完整性
  enforceUploaderTags(data);
  enforceRecordingStatus(data);
  validateLibrary(data);
  const version = await libraryRepository.replaceLockedLibrary(
    client,
    row,
    data,
    { background },
  );
  // 计算本次新增的歌曲和资源 ID，供审计与活动记录使用
  const oldTrackIds = new Set(row.data.tracks.map((t) => t.id));
  const oldResourceIds = new Set(row.data.videos.map((v) => v.id));
  await recordActivity(client, actor, "import.write", {
    jobId,
    version,
    previousVersion: row.version,
    trackIds: data.tracks
      .filter((t) => !oldTrackIds.has(t.id))
      .map((t) => t.id),
    resourceIds: data.videos
      .filter((v) => !oldResourceIds.has(v.id))
      .map((v) => v.id),
  });
}
