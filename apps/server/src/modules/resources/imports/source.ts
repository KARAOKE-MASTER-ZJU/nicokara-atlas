import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { transaction } from "@/infra/db/database.js";
import type { DetailedVideo, SourceInput } from "@atlas/bilibili";
import { detectImportSource, parseImportSource } from "@atlas/bilibili";
import type { LibraryRow } from "@/modules/library/model.js";
import { appendImportPart, unclassifiedTrack } from "./parts.js";
import { saveImportedLibrary } from "./library-write.js";
import { saveResourceReview } from "./reviews.js";
import { choosePartDestination, planVideoParts } from "./attribution.js";
import { enqueueImport } from "./enqueue.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as importRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/** 识别并校验视频、UP 主、合集或收藏夹来源，在资源队列中创建或复用对应的导入任务。 */
export async function createImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
) {
  const source = value as SourceInput | { kind?: "auto"; input: string };
  if (!source || typeof source.input !== "string" || source.input.length > 2000)
    throw Object.assign(Error("请输入来源链接或 ID"), { status: 400 });
  let input: SourceInput;
  try {
    const parsed =
      source.kind && source.kind !== "auto"
        ? { kind: source.kind, input: source.input }
        : detectImportSource(source.input);
    parseImportSource(parsed.kind, parsed.input);
    input = { kind: parsed.kind, input: parsed.input.trim() };
  } catch (error) {
    throw Object.assign(error as Error, { status: 400 });
  }
  return transaction(pool, async (client) => {
    await queueRepository.lockSubmissions(client);
    return enqueueImport(
      client,
      input,
      input.kind === "video" ? 1 : null,
      actor,
    );
  });
}

/** 按分 P 的归属方案分别入库、记录待核对项或跳过，返回新增、待核对和被筛除的数量。 */
export async function importItem(
  client: PoolClient,
  row: LibraryRow,
  item: DetailedVideo,
  jobId: string,
  actor: Actor | null,
  prepared?: PreparedSource,
) {
  if (item.metadataComplete === false || !item.parts?.length)
    throw Error("视频分P目录不完整，请重试");
  const data = structuredClone(row.data);
  // 预判期间用户可能改过歌名。只有预判所用的版本仍是当前版本，才能直接使用那次匹配结果。
  const plan =
    prepared && prepared.snapshot.version === row.version
      ? prepared.plan
      : planVideoParts(data, item);
  let added = 0;
  let pending = 0;
  for (const part of plan.parts) {
    const review = (await importRepository.readReviewStatus(client, [part.id]))
      .rows[0];
    const catalogExtended =
      data.tracks.length !== plan.trackCount ||
      data.versions.length !== plan.versionCount;
    const destination = choosePartDestination(
      data,
      item,
      part,
      catalogExtended,
      review?.status,
    );
    switch (destination.kind) {
      case "track":
        added += appendImportPart(
          data,
          item,
          part.entry.part,
          destination.trackId,
          destination.versionId,
        );
        break;
      case "unclassified":
        added += appendImportPart(
          data,
          item,
          part.entry.part,
          unclassifiedTrack(data).id,
        );
        break;
      case "review":
        pending += await saveResourceReview(
          client,
          jobId,
          item,
          destination.entry,
          { reopenResolved: review?.status === "resolved" },
        );
        break;
      case "skip":
        break;
    }
  }
  if (added) await saveImportedLibrary(client, row, data, actor, jobId);
  return { added, pending, filtered: item.parts.length - plan.parts.length };
}

export interface PreparedSource {
  snapshot: LibraryRow;
  plan: ReturnType<typeof planVideoParts>;
}

/** 在加写锁前读曲库并预判分 P 归属，同时返回计算时的曲库修订号，供写入时核对。 */
export async function prepareSourceParts(
  db: DatabaseQuery,
  item: DetailedVideo,
): Promise<PreparedSource | undefined> {
  if (item.metadataComplete === false || !item.parts?.length) return;
  const snapshot = await libraryRepository.readCurrent(db);
  if (!snapshot) return;
  return {
    snapshot,
    plan: planVideoParts(snapshot.data, item),
  };
}
