import type {
  MetadataCatalog,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";

/**
 * 从全量邦邦目录中筛出无类型冲突的原创曲目、对应原创版本、相关演唱者及复核记录
 * @param catalog 全量邦邦元数据目录
 * @returns 仅含原创曲目的子目录
 */
export function originalCatalog(catalog: MetadataCatalog) {
  const tracks = catalog.tracks.filter(
    (t) => t.songType === "original" && !t.typeConflict,
  );
  const trackIds = new Set(tracks.map((t) => t.id));
  const versions = catalog.versions.filter(
    (v) => trackIds.has(v.trackId) && v.songType === "original",
  );
  const actorIds = new Set(
    versions.flatMap((v) => [...v.performerIds, ...(v.vocalistIds || [])]),
  );
  return {
    ...catalog,
    tracks,
    versions,
    performers: catalog.performers.filter((p) => actorIds.has(p.id)),
    reviews: catalog.reviews.filter(
      (r) =>
        trackIds.has(r.evidence?.trackId as string) ||
        (r.evidence?.trackIds as string[] | undefined)?.some((id) =>
          trackIds.has(id),
        ),
    ),
  };
}

/**
 * 对齐新旧两期原创目录的曲目与版本 ID，保持已发布 ID 稳定（即使第二来源后续提供了新主标题）
 * @param incoming 本期新采集的候选原创目录
 * @param previous 上期已发布的正式原创目录
 * @param options allowScopeChange 为 true 时允许来源合并/拆分导致的多对一或一对多变更
 * @returns 已对齐稳定 ID 的新目录副本
 */
export function reconcileIds(
  incoming: MetadataCatalog,
  previous: MetadataCatalog,
  { allowScopeChange = false } = {},
) {
  const result = structuredClone(incoming);
  const mapping = new Map<string, string>();
  const occupied = new Set<string>();
  // 按共享的外部来源 ID 匹配上期曲目，保持已发布 track.id 不漂移；出现合并/拆分且未授权范围变更时抛错拦截
  for (const track of result.tracks) {
    const ids = new Set((track.sources || [track.source]).map((s) => s.id));
    const matches = previous.tracks.filter((t) =>
      (t.sources || [t.source]).some((s) => ids.has(s.id)),
    );
    if (matches.length > 1 && !allowScopeChange)
      throw new Error(`Ambiguous prior source mapping: ${track.id}`);
    let stable =
      matches.find((t) => t.id === track.id)?.id || matches[0]?.id || track.id;
    if (occupied.has(stable)) {
      if (!allowScopeChange)
        throw new Error(`Source split requires review: ${stable}`);
      stable = track.id;
    }
    if (occupied.has(stable))
      throw new Error(`Duplicate incoming ID: ${stable}`);
    occupied.add(stable);
    mapping.set(track.id, stable);
    track.id = stable;
  }
  // 将版本与复核记录中的 trackId/version.id 同步映射到稳定 ID
  for (const v of result.versions) {
    v.trackId = mapping.get(v.trackId)!;
    const prior = previous.versions.find(
      (p) =>
        p.trackId === v.trackId &&
        JSON.stringify(p.performerIds) === JSON.stringify(v.performerIds) &&
        JSON.stringify(p.variant) === JSON.stringify(v.variant),
    );
    v.id = prior?.id || `metadata:${key(v.trackId, v.performerIds, v.variant)}`;
  }
  for (const r of result.reviews) {
    if (r.evidence?.trackId)
      r.evidence.trackId =
        mapping.get(r.evidence.trackId as string) || r.evidence.trackId;
    if (r.evidence?.trackIds)
      r.evidence.trackIds = (r.evidence.trackIds as string[]).map(
        (id) => mapping.get(id) || id,
      );
  }
  return result;
}

/**
 * 计算单首曲目（含别名、来源、版本与演唱者）的有序指纹，用于判别实质性内容变更
 * @param catalog 所属目录
 * @param track 目标曲目
 * @returns 序列化指纹字符串
 */
function fingerprint(catalog: MetadataCatalog, track: MetadataTrack) {
  return JSON.stringify({
    title: track.title,
    aliases: [...(track.aliases || [])].sort(),
    songType: track.songType,
    sources: (track.sources || [track.source]).map((s) => s.id).sort(),
    versions: catalog.versions
      .filter((v) => v.trackId === track.id)
      .map((v) => ({
        id: v.id,
        performerIds: v.performerIds,
        vocalistIds: [...(v.vocalistIds || [])].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
}

/**
 * 对比上期与本期原创目录，计算新增、修改及不再确认的曲目 ID 集合
 * @param previous 上期已发布的原创目录
 * @param incoming 本期对齐 ID 后的原创目录
 * @returns added / changed / noLongerConfirmed 三类曲目 ID 列表
 */
export function originalDelta(
  previous: MetadataCatalog,
  incoming: MetadataCatalog,
) {
  const before = new Map(previous.tracks.map((t) => [t.id, t]));
  const after = new Map(incoming.tracks.map((t) => [t.id, t]));
  return {
    added: incoming.tracks.filter((t) => !before.has(t.id)).map((t) => t.id),
    changed: incoming.tracks
      .filter(
        (t) =>
          before.has(t.id) &&
          fingerprint(previous, before.get(t.id)!) !== fingerprint(incoming, t),
      )
      .map((t) => t.id),
    noLongerConfirmed: previous.tracks
      .filter((t) => !after.has(t.id))
      .map((t) => t.id),
  };
}
