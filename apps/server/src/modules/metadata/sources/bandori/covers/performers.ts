import type {
  LibraryData,
  LibraryTrack,
  LibraryVersion,
} from "@/modules/library/model.js";
import type {
  MetadataCatalog,
  MetadataPerformer,
  MetadataTrack,
  MetadataVersion,
} from "@/modules/metadata/catalog.js";
import { createHash } from "node:crypto";
import { sourceTrack as findSourceTrack } from "@atlas/shared/rules/import-review";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);
const key = (value: string) =>
  value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
// 人工核实的跨企划翻唱映射：Bestdori 765 对应 LL-Fans 已有曲目《START!! True dreams》(llfans:track:337)
const reviewedLinks = [
  {
    sourceId: "bestdori:music:765",
    title: "START!! True dreams",
    trackId: "llfans:track:337",
    credit: "Poppin'Party",
  },
];
function newPerformerReport() {
  return {
    addedVersions: 0,
    removedVersions: 0,
    movedResources: 0,
    linkedVersions: 0,
    matchedTracks: 0,
    missingCredits: [] as {
      trackId: string;
      title: string;
      sourceVersionId?: string;
      reason?: string;
    }[],
    unmatchedTracks: [] as { id: string; title: string }[],
  };
}
type PerformerReport = ReturnType<typeof newPerformerReport>;

/**
 * 为翻唱来源曲目查找曲库中对应的主曲目（支持来源 ID 匹配与人工核实的跨企划对照）
 * @param data 曲库数据
 * @param full 全量邦邦目录
 * @param performers 目录演唱者索引
 * @param sourceTrack 翻唱来源曲目
 * @returns 命中的曲库曲目；未命中时返回 undefined
 */
function resolveTrack(
  data: LibraryData,
  full: MetadataCatalog,
  performers: Map<string, MetadataPerformer>,
  sourceTrack: MetadataTrack,
) {
  const reviewed = reviewedLinks.find(
    (link) =>
      link.title === sourceTrack.title &&
      (sourceTrack.sources || []).some((s) => s.id === link.sourceId) &&
      full.versions.some(
        (v) =>
          v.trackId === sourceTrack.id &&
          v.performerIds.map((id) => performers.get(id)?.name).join("、") ===
            link.credit,
      ),
  );
  return (
    findSourceTrack(data, sourceTrack.id) ||
    (reviewed &&
      data.tracks.find(
        (t) => t.id === reviewed.trackId && t.title === reviewed.title,
      ))
  );
}

/**
 * 查找或创建邦邦翻唱乐队的曲库演唱者标签（同名冲突时抛错阻止误关联）
 * @param data 曲库数据
 * @param p 元数据演唱者对象
 * @returns 曲库标签 ID
 */
function ensurePerformerTag(data: LibraryData, p: MetadataPerformer) {
  const existing = data.tags.filter(
    (t) =>
      !t.mergedInto &&
      t.scope === "songVersion" &&
      (t.id.startsWith("performer-") ||
        ["performer", "歌手/乐队"].includes(t.category!)) &&
      key(t.name) === key(p.name),
  );
  if (existing.length > 1) throw Error(`Ambiguous performer tag: ${p.name}`);
  if (existing.length) return existing[0].id;
  const id = "performer-bandori:" + hash(key(p.name));
  if (data.tags.some((t) => t.id === id))
    throw Error("Bandori performer tag ID collision");
  data.tags.push({
    id,
    name: p.name,
    scope: "songVersion",
    category: "歌手/乐队",
    sidebarScope: "song",
    sidebarGroup: "歌手/乐队",
    aliases: p.aliases || [],
  });
  return id;
}

/**
 * 将历史自动生成的独立翻唱版本（bandori-cover-version:）下的视频、备注与标签迁回主版本并清理旧壳（人工版本原样保留）
 * @param data 曲库数据（原地修改）
 * @param track 所属曲目
 * @param source 来源版本记录
 * @param targets 主版本列表
 * @param report 执行统计报告
 */
function moveLegacyResources(
  data: LibraryData,
  track: LibraryTrack,
  source: MetadataVersion,
  targets: LibraryVersion[],
  report: PerformerReport,
) {
  const legacy = data.versions.filter(
    (v) =>
      v.trackId === track.id && v.bandoriCoverSource?.versionId === source.id,
  );
  const target = targets.find((v) => v.originalArtistSource) || targets[0];
  for (const version of legacy) {
    if (version.id.startsWith("bandori-cover-version:")) {
      for (const video of data.videos)
        if (video.songVersionId === version.id) {
          video.songVersionId = target.id;
          report.movedResources++;
        }
      if (version.note)
        target.note = [target.note, version.note].filter(Boolean).join("\n");
      target.tagIds = [...new Set([...target.tagIds, ...version.tagIds])];
      data.versions = data.versions.filter((v) => v !== version);
      report.removedVersions++;
    } // 既有手工创建的翻唱版本不做自动移除
  }
}

/**
 * 将单条邦邦翻唱版本的乐队署名与来源证据挂载到曲目主版本上，并迁移遗留翻唱壳版本资源
 * @param data 曲库数据（原地修改）
 * @param track 曲库目标曲目
 * @param source 翻唱元数据版本
 * @param sourceTrackId 翻唱元数据曲目 ID
 * @param performers 目录演唱者索引
 * @param report 执行统计报告
 */
function attachPerformance(
  data: LibraryData,
  track: LibraryTrack,
  source: MetadataVersion,
  sourceTrackId: string,
  performers: Map<string, MetadataPerformer>,
  report: PerformerReport,
) {
  // 校验翻唱乐队署名和外部 HTTPS 来源证据完整
  const credits = source.performerIds.map((id) => performers.get(id));
  const evidence = (source.sources || []).filter(
    (s) =>
      ["bestdori", "moenotes"].includes(s.source) &&
      s.id &&
      s.url?.startsWith("https://"),
  );
  if (
    !credits.length ||
    !credits.every((p): p is MetadataPerformer => Boolean(p?.name?.trim())) ||
    !evidence.length
  ) {
    report.missingCredits.push({
      trackId: track.id,
      sourceVersionId: source.id,
      title: track.title,
    });
    return;
  }
  // 筛选可承载翻唱署名的非翻唱壳主版本，找不到时记录缺原唱版本
  const targets = data.versions.filter(
    (v) =>
      v.trackId === track.id &&
      !v.id.startsWith("bandori-cover-version:") &&
      !v.bandoriCoverSource,
  );
  if (!targets.length) {
    report.missingCredits.push({
      trackId: track.id,
      title: track.title,
      reason: "Missing original version",
    });
    return;
  }

  // 写入 bandoriCoverCredits 证据并追加乐队检索标签，再回收旧翻唱壳版本
  const tagIds = credits.map((p) => ensurePerformerTag(data, p));
  const credit = {
    versionId: source.id,
    trackId: sourceTrackId,
    performerNames: credits.map((p) => p.name),
    tagIds,
    sources: evidence,
  };
  for (const version of targets) {
    version.bandoriCoverCredits = version.bandoriCoverCredits || [];
    if (!version.bandoriCoverCredits.some((c) => c.versionId === source.id)) {
      version.bandoriCoverCredits.push(credit);
      report.linkedVersions++;
    }
    version.tagIds = [...new Set([...version.tagIds, ...tagIds])];
  }
  moveLegacyResources(data, track, source, targets, report);
}

/**
 * 为曲库中所有「邦多利翻唱」曲目关联对应的邦邦翻唱乐队署名与标签，并输出未匹配曲目清单
 * @param data 曲库数据（原地修改）
 * @param full 全量邦邦元数据目录
 * @returns 挂载统计、缺失署名及未匹配翻唱曲报告
 */
export function applyBandoriCoverPerformers(
  data: LibraryData,
  full: MetadataCatalog,
) {
  const report = newPerformerReport();
  const coverIds = new Set(
    data.tags
      .filter(
        (t) =>
          t.id === "bandori-cover" ||
          (t.name === "邦多利翻唱" && t.scope === "track"),
      )
      .map((t) => t.id),
  );
  const matched = new Set<string>();
  const performers = new Map(full.performers.map((p) => [p.id, p]));
  // 逐首匹配邦邦非原创曲目，将其翻唱乐队署名附加到对应曲库版本
  for (const sourceTrack of full.tracks) {
    const track = resolveTrack(data, full, performers, sourceTrack);
    if (
      !track ||
      !track.tagIds.some((id) => coverIds.has(id)) ||
      sourceTrack.typeConflict ||
      sourceTrack.songType === "original"
    )
      continue;
    matched.add(track.id);
    for (const source of full.versions.filter(
      (v) => v.trackId === sourceTrack.id,
    )) {
      attachPerformance(
        data,
        track,
        source,
        sourceTrack.id,
        performers,
        report,
      );
    }
  }
  report.matchedTracks = matched.size;
  report.unmatchedTracks = data.tracks
    .filter(
      (t) => t.tagIds.some((id) => coverIds.has(id)) && !matched.has(t.id),
    )
    .map((t) => ({ id: t.id, title: t.title }));
  return report;
}
