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

/**
 * 识别并校验视频、UP 主、合集或收藏夹来源，在队列中创建或复用对应的导入任务
 * @param pool 数据库连接池
 * @param value 请求体，包含来源链接/ID 以及可选来源类型
 * @param actor 提交操作的用户身份
 * @returns 创建或复用的导入任务记录
 */
export async function createImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
) {
  const source = value as SourceInput | { kind?: "auto"; input: string };
  if (!source || typeof source.input !== "string" || source.input.length > 2000)
    throw Object.assign(Error("请输入来源链接或 ID"), { status: 400 });
  // 自动探测或按显式类型解析来源，确保链接或 ID 格式有效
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

/**
 * 将单个来源视频的各分 P 按归属方案写入曲库、送入人工核对或跳过
 * @param client 事务内的数据库连接
 * @param row 已加锁的曲库原始行
 * @param item 完整 B 站视频元数据
 * @param jobId 当前导入任务 ID
 * @param actor 触发导入的操作者身份
 * @param prepared 加锁前预计算的归属方案及曲库快照版本
 * @returns 本视频的新增条数、新增待核对数与被规则筛除的分 P 数
 */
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
  // 并发编辑校核：只有预判时的曲库版本与当前加锁版本一致时才复用预判结果，否则基于最新曲库重算
  const plan =
    prepared && prepared.snapshot.version === row.version
      ? prepared.plan
      : planVideoParts(data, item);
  let added = 0;
  let pending = 0;
  for (const part of plan.parts) {
    // 结合核对表状态及同视频前面分 P 是否扩展了曲目/版本目录，决定当前分 P 最终去向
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

// 加锁前预计算的来源分 P 归属结果与对应曲库版本快照
export interface PreparedSource {
  snapshot: LibraryRow;
  plan: ReturnType<typeof planVideoParts>;
}

/**
 * 在进入写锁事务前读取曲库快照并预判分 P 归属，供写入时按版本号核对复用
 * @param db 数据库查询对象
 * @param item 完整 B 站视频元数据
 * @returns 曲库快照与分 P 归属方案；元数据不完整或曲库不存在时返回 undefined
 */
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
