import type { PoolClient } from "pg";
import {
  validateCatalog,
  type MetadataCatalog,
} from "@/modules/metadata/catalog.js";
import { splitBandoriPerformerCredits } from "@/modules/metadata/sources/bandori/performers.js";
import * as repository from "./repository.js";
/**
 * 将目录中的曲目、演唱者、版本实体及其来源引用写入元数据表
 * @param client 当前事务数据库连接
 * @param catalog 校验通过的元数据目录
 */
async function writeEntities(client: PoolClient, catalog: MetadataCatalog) {
  for (const [kind, items] of [
    ["track", catalog.tracks],
    ["performer", catalog.performers],
    ["version", catalog.versions],
  ] as const) {
    for (const item of items) {
      const sources = item.sources || [item.source];
      await repository.saveEntity(client, [
        item.id,
        kind,
        item.projectId,
        item,
      ]);
      for (const source of sources)
        await repository.saveSource(client, [
          source!.id,
          item.id,
          source!.sourceId,
          source!.url,
          source!.collectedAt,
        ]);
    }
  }
}

/**
 * 写入版本与曲目、演唱者（含人声成员）的关联表记录
 * @param client 当前事务数据库连接
 * @param catalog 校验通过的元数据目录
 */
async function writeVersionLinks(client: PoolClient, catalog: MetadataCatalog) {
  for (const version of catalog.versions) {
    await repository.setVersionTrack(client, [version.id, version.trackId]);
    await repository.clearVersionPerformers(client, [version.id]);
    for (const performerId of new Set([
      ...version.performerIds,
      ...(version.vocalistIds || []),
    ]))
      await repository.linkPerformer(client, [version.id, performerId]);
  }
}

/**
 * 将来源元数据目录落入元数据表（事务边界由调用方控制，各来源按需决定提交时机）
 * @param client 当前事务数据库连接
 * @param input 待写入的元数据目录
 * @returns 本次写入的曲目、版本、演唱者数量统计
 */
export async function storeCatalog(client: PoolClient, input: MetadataCatalog) {
  // 预处理邦邦复合署名并校验目录完整性
  const catalog = splitBandoriPerformerCredits(input);
  validateCatalog(catalog);
  // 依次写入企划、实体与来源、版本关联及待复核记录
  for (const project of catalog.projects)
    await repository.saveProject(client, [
      project.id,
      project.name,
      project.source,
    ]);
  await writeEntities(client, catalog);
  await writeVersionLinks(client, catalog);
  for (const item of catalog.reviews)
    await repository.saveReview(client, [item.id, item.reason, item.evidence]);
  return {
    tracks: catalog.tracks.length,
    versions: catalog.versions.length,
    performers: catalog.performers.length,
  };
}
