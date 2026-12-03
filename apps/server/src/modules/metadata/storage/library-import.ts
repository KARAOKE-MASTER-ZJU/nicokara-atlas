import type { Pool } from "pg";
import type { LibraryData } from "@/modules/library/model.js";
import type { MetadataCatalog } from "@/modules/metadata/catalog.js";
import * as libraryRepository from "@/modules/library/repository.js";
import * as repository from "./repository.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import { transaction } from "@/infra/db/database.js";
import { previewLibrary } from "@/modules/metadata/reconcile/preview-library.js";
import { validateLibrary } from "@/modules/library/model.js";
import { enforceRecordingStatus } from "@/modules/library/tags.js";
import { splitBandoriPerformerCredits } from "@/modules/metadata/sources/bandori/performers.js";
import { key } from "@/modules/metadata/identity.js";

/**
 * 修复曲库中历史元数据演唱者标签前缀（metadata-performer: -> performer-metadata:）并同步拆分邦邦复合署名
 * @param library 当前曲库数据
 * @param catalog 元数据目录
 * @returns 修复后的曲库副本
 */
export function repairMetadataSingerTags(
  library: LibraryData,
  catalog: MetadataCatalog,
) {
  const data = structuredClone(library);
  // 迁移旧版 metadata-performer: 标签 ID 到 performer-metadata: 并回写引用
  const remap = new Map<string, string>();
  for (const tag of data.tags)
    if (tag.id.startsWith("metadata-performer:")) {
      const old = tag.id;
      tag.id = old.replace("metadata-performer:", "performer-metadata:");
      remap.set(old, tag.id);
    }
  for (const item of [...data.tracks, ...data.versions, ...data.videos])
    item.tagIds = item.tagIds.map((id) => remap.get(id) || id);
  // 按拆分后的邦邦演唱者重新对齐版本标签与默认展示名
  const split = splitBandoriPerformerCredits(catalog);
  const names = new Map(split.performers.map((p) => [p.id, p.name]));
  for (const source of split.versions) {
    const target = data.versions.find((v) => v.id === source.id);
    if (
      !target ||
      !target.tagIds.some((id) => id.startsWith("performer-metadata:"))
    )
      continue;
    const ids = source.performerIds.map(
      (id) => `performer-metadata:${key(id)}`,
    );
    for (const [index, id] of ids.entries())
      if (!data.tags.some((t) => t.id === id))
        data.tags.push({
          id,
          name: names.get(source.performerIds[index])!,
          category: "performer",
          scope: "songVersion",
          aliases: [],
          status: "active",
        });
    target.tagIds = [
      ...new Set([
        ...target.tagIds.filter((id) => !id.startsWith("performer-metadata:")),
        ...ids,
      ]),
    ];
    const raw = catalog.versions.find((v) => v.id === source.id);
    const rawNames = raw!.performerIds.map(
      (id) => catalog.performers.find((p) => p.id === id)!.name,
    );
    const expected = source.performerIds.map((id) => names.get(id));
    if (
      [
        rawNames.join("、"),
        rawNames.join(" × "),
        expected.join("、"),
        expected.join(" × "),
      ].includes(target.displayName)
    )
      target.displayName = expected.join(" × ");
  }
  // 清理不再被任何实体引用的孤立 performer-metadata: 标签
  const used = new Set(
    [...data.tracks, ...data.versions, ...data.videos].flatMap((i) => i.tagIds),
  );
  data.tags = data.tags.filter(
    (t) => !t.id.startsWith("performer-metadata:") || used.has(t.id),
  );
  return data;
}

/**
 * 将元数据目录纯内存合并进现有曲库并补齐企划标签（生产入库与无库本地预览共用）
 * @param current 当前曲库数据
 * @param catalog 待合并的元数据目录
 * @returns 校验通过的合并曲库、待复核列表及新增统计报告
 */
export function mergeMetadataLibrary(
  current: LibraryData,
  catalog: MetadataCatalog,
) {
  // 前端仅展示团体/名义署名，个人人声证据保留在元数据表，因此清空 vocalistIds 后再合并
  const displayCatalog = {
    ...catalog,
    versions: catalog.versions.map((v) => ({ ...v, vocalistIds: [] })),
  };
  const repaired = repairMetadataSingerTags(current, displayCatalog);
  const { library, reviews } = previewLibrary(displayCatalog, repaired);
  // 为本次新追加的曲目自动挂载所属企划标签
  const previousIds = new Set(current.tracks.map((t) => t.id));
  for (const project of catalog.projects) {
    const tracks = library.tracks.filter(
      (t) =>
        !previousIds.has(t.id) &&
        catalog.tracks.some((s) => s.id === t.id && s.projectId === project.id),
    );
    if (!tracks.length) continue;
    let tag = library.tags.find(
      (t) => t.scope === "track" && t.name === project.name,
    );
    if (!tag) {
      tag = {
        id: `metadata-project:${project.id}`,
        name: project.name,
        category: "企划",
        aliases: [],
        scope: "track",
        status: "active",
      };
      library.tags.push(tag);
    }
    for (const track of tracks) track.tagIds.push(tag.id);
  }
  // 校验曲库合法性，并在内容有变化时重算收录状态标签
  const changed = JSON.stringify(library) !== JSON.stringify(current);
  const validated = validateLibrary(library);
  if (changed) enforceRecordingStatus(validated);
  return {
    library: validated,
    reviews,
    report: {
      addedTracks: library.tracks.length - current.tracks.length,
      addedVersions: library.versions.length - current.versions.length,
      pendingReviews: reviews.length,
      changed,
    },
  };
}

/**
 * 在数据库事务中加锁追加导入元数据目录到主曲库，并触发新入库曲目的资源检索入队
 * @param pool PostgreSQL 连接池
 * @param catalog 待导入的元数据目录
 * @returns 导入统计报告（含资源检索入队结果）
 */
export async function importMetadataLibrary(
  pool: Pool,
  catalog: MetadataCatalog,
) {
  return transaction(pool, async (client) => {
    // 锁定主曲库防止并发编辑丢失；主曲库缺失时拒绝初始化生产数据
    const current = await libraryRepository.lockLibrary(client);
    if (!current)
      throw new Error(
        "Missing main library; refusing to initialise production data",
      );
    // 执行内存合并并持久化待复核记录
    const {
      library: validated,
      reviews,
      report,
    } = mergeMetadataLibrary(current.data, catalog);
    for (const item of reviews)
      await repository.saveReview(client, [
        item.id,
        item.reason,
        item.evidence,
      ]);
    if (!report.changed) return report;
    // 写回主曲库、回标已入库元数据实体，并将新增曲目加入资源检索队列
    await libraryRepository.replaceLockedLibrary(client, current, validated);
    for (const item of [...catalog.tracks, ...catalog.versions])
      if (
        validated.tracks.some((t) => t.id === item.id) ||
        validated.versions.some((v) => v.id === item.id)
      )
        await repository.markEntityImported(client, [item.id]);
    return {
      ...report,
      resourceSearch: await queueImportedSongs(client, current.data, validated),
    };
  });
}
