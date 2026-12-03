import type { LibraryData } from "@/modules/library/model.js";
import {
  append as appendImportedTrack,
  sourceTrack as findSourceTrack,
} from "@atlas/shared/rules/import-review";
import { key } from "@/modules/metadata/identity.js";
import {
  review,
  validateCatalog,
  type MetadataCatalog,
  type MetadataReview,
} from "@/modules/metadata/catalog.js";
import { splitBandoriPerformerCredits } from "@/modules/metadata/sources/bandori/performers.js";
/**
 * 将元数据目录以保守追加方式合入现有曲库用于预览（仅追加新记录，命中已有同名曲目时登记待复核而非改写手工数据）
 * @param catalog 待合入的元数据目录
 * @param library 当前曲库数据
 * @returns 合入后的曲库副本与本次产生的待复核列表
 */
export function previewLibrary(catalog: MetadataCatalog, library: LibraryData) {
  // 拆分邦邦复合署名并校验目录结构完整性
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const result = structuredClone(library);
  const reviews = { reviews: [] as MetadataReview[] };
  const trackIds = new Map<string, string>();
  // 逐首匹配或追加曲目；命中已有同名候选时写入待复核队列
  for (const track of catalog.tracks) {
    const target =
      findSourceTrack(result, track.id) ||
      appendImportedTrack(result, {
        id: track.id,
        title: track.title,
        aliases: track.aliases || [],
        note: "",
        tagIds: [],
      });
    trackIds.set(track.id, target.id);
    if (target.importReview?.status === "pending")
      review(reviews, "existing_library_title_match", {
        trackId: track.id,
        title: track.title,
        candidateIds: target.importReview.candidateIds,
      });
  }
  // 仅为版本实际引用到的演唱者补齐曲库标签
  const usedCredits = new Set(
    catalog.versions.flatMap((v) => [
      ...v.performerIds,
      ...(v.vocalistIds || []),
    ]),
  );
  for (const performer of catalog.performers.filter((p) =>
    usedCredits.has(p.id),
  )) {
    const id = `performer-metadata:${key(performer.id)}`;
    if (!result.tags.some((t) => t.id === id))
      result.tags.push({
        id,
        name: performer.name,
        aliases: [],
        category: "performer",
        scope: "songVersion",
        status: "active",
      });
  }
  // 追加尚不存在的曲目版本并关联对应演唱者标签
  for (const version of catalog.versions) {
    if (
      !trackIds.has(version.trackId) ||
      result.versions.some((v) => v.id === version.id)
    )
      continue;
    const creditIds = [
      ...new Set([...version.performerIds, ...(version.vocalistIds || [])]),
    ];
    result.versions.push({
      id: version.id,
      trackId: trackIds.get(version.trackId)!,
      displayName: creditIds
        .map((id) => catalog.performers.find((p) => p.id === id)!.name)
        .join(" × "),
      note: "",
      tagIds: creditIds.map((id) => `performer-metadata:${key(id)}`),
    });
  }
  return { library: result, reviews: reviews.reviews };
}
