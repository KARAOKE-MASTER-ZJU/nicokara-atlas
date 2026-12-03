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
// Reviewed cross-project work: Bestdori 765 is the Liella! song already in llfans.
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
    } // Pre-existing manual versions are retained.
  }
}
function attachPerformance(
  data: LibraryData,
  track: LibraryTrack,
  source: MetadataVersion,
  sourceTrackId: string,
  performers: Map<string, MetadataPerformer>,
  report: PerformerReport,
) {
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
