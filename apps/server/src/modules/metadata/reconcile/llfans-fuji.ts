import { sourceTrack } from "@atlas/shared/rules/import-review";
import type {
  LibraryData,
  LibraryVersion,
  LibraryTag,
} from "@/modules/library/model.js";
import { llFansSingerKey } from "@/modules/metadata/sources/llfans/credits.js";
import {
  hasSourceId,
  mergeConfirmedTracks,
  mergeConfirmedVersions,
  mergeNotes,
  removeTracksWithoutVideos,
  retainSourceIds,
} from "./merge.js";
import type { LibraryPolicyReport } from "./merge.js";
import type { SourceBinding } from "./references.js";

// The catalog decisions recorded in scripts/metadata/README.md (2026-10-12)
// distinguish a manually excluded song from a radio exercise outside the karaoke catalog.
const radioExerciseId = "625";
const radioExerciseTracks = new Set(["llfans:track:" + radioExerciseId]);
export const excludedLlSongs = new Map([
  ["249", "As Time Goes By：保留人工排除，不自动恢复"],
  [radioExerciseId, "广播体操：排除出常规可唱曲库"],
]);

// LL 594 and Fuji 5841 credit different casts for the same recording of 異次元★♥BIGBANG.
// Only this pair has been confirmed. Matching the title would also merge unrelated versions.
// Official release credits: https://www.ijigen-fes.jp/utagassen/theme.php
const bigBang = {
  llTrack: "llfans:track:594",
  fujiTrack: "fujiwarahaji:music:5841",
  llVersion: "llfans:selected:594",
  fujiVersion: "fujiwarahaji:associated:5841",
  performers: [
    "島村卯月",
    "最上静香",
    "月岡恋鐘",
    "高海千歌",
    "上原歩夢",
    "澁谷かのん",
    "日野下花帆",
  ],
  source: "https://www.lovelive-anime.jp/nijigasaki/detail.php?p=01_2579",
};

function mergeBigBangTracks(input: LibraryData) {
  const ll = sourceTrack(input, bigBang.llTrack);
  const fuji = sourceTrack(input, bigBang.fujiTrack);
  const keep = ll ?? fuji;
  if (!keep) return;
  // The first import already registered both source IDs. Keep its library ID;
  // when both standalone records predate the rule, the LL record takes precedence.
  const merged =
    fuji && fuji !== keep ? mergeConfirmedTracks(input, keep, fuji) : undefined;
  const library = merged?.library ?? input;
  const tracks = library.tracks.map((track) =>
    track.id === keep.id
      ? {
          ...track,
          additionalIds: retainSourceIds(track, [
            bigBang.llTrack,
            bigBang.fujiTrack,
          ]),
        }
      : track,
  );
  return {
    library: { ...library, tracks },
    trackId: keep.id,
    remap: merged?.remap,
  };
}

function officialCredits(tags: LibraryTag[]) {
  const updatedTags = [...tags];
  const ids = bigBang.performers.map((name) => {
    const existing = updatedTags.find(
      (tag) =>
        !tag.mergedInto &&
        tag.scope === "songVersion" &&
        (tag.category === "performer" || tag.category === "歌手/乐队") &&
        tag.name === name,
    );
    if (existing) return existing.id;
    const id = "performer-llfans:" + llFansSingerKey(name);
    updatedTags.push({
      id,
      name,
      category: "performer",
      scope: "songVersion",
      aliases: [],
      status: "active",
    });
    return id;
  });
  return { tags: updatedTags, ids };
}

function creditBigBangVersion(
  library: LibraryData,
  trackId: string,
  keep: LibraryVersion,
): LibraryData {
  const { tags, ids } = officialCredits(library.tags);
  const nonPerformers = keep.tagIds.filter((id) => {
    const category = tags.find((tag) => tag.id === id)?.category;
    return (
      !id.startsWith("performer-") &&
      category !== "performer" &&
      category !== "歌手/乐队"
    );
  });
  const attribution = "七人阵容依据：" + bigBang.source;
  const credited: LibraryVersion = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      bigBang.llVersion,
      bigBang.fujiVersion,
    ]),
    trackId,
    displayName: bigBang.performers.join("、"),
    tagIds: [...new Set([...nonPerformers, ...ids])],
    note: keep.note!.includes(attribution)
      ? keep.note
      : mergeNotes(keep.note, attribution),
  };
  return {
    ...library,
    tags,
    versions: library.versions.map((version) =>
      version.id === keep.id ? credited : version,
    ),
  };
}

function mergeBigBangVersions(library: LibraryData, trackId: string) {
  let keep =
    library.versions.find((version) =>
      hasSourceId(version, bigBang.llVersion),
    ) ?? library.versions.find((version) => version.id === bigBang.fujiVersion);
  if (!keep) {
    keep = {
      id: bigBang.llVersion,
      trackId,
      displayName: "",
      note: "",
      tagIds: [],
    };
    library = { ...library, versions: [...library.versions, keep] };
  }
  const other = library.versions.find(
    (version) => version !== keep && hasSourceId(version, bigBang.fujiVersion),
  );
  const merged = other
    ? mergeConfirmedVersions(library, keep, other)
    : undefined;
  return {
    library: creditBigBangVersion(
      merged?.library ?? library,
      trackId,
      merged?.kept ?? keep,
    ),
    remap: merged?.remap,
  };
}

export function applyLlLibraryPolicy(input: LibraryData) {
  const { library, removedTracks, removedVersions } = removeTracksWithoutVideos(
    input,
    radioExerciseTracks,
    "广播体操已有资源，需先核对资源去向；拒绝自动删除",
  );
  const track = mergeBigBangTracks(library);
  const version = track && mergeBigBangVersions(track.library, track.trackId);
  const report: LibraryPolicyReport = {
    removedTracks,
    removedVersions,
    mergedTracks: track?.remap ? [track.remap.from] : [],
    mergedVersions: version?.remap ? [version.remap.from] : [],
    itemRemaps: [track?.remap, version?.remap].filter(
      (link) => link !== undefined,
    ),
  };
  return { library: version?.library ?? library, report };
}

export function bigBangSourceBindings(library: LibraryData): SourceBinding[] {
  const track = sourceTrack(library, bigBang.fujiTrack);
  const version = library.versions.find((item) =>
    hasSourceId(item, bigBang.fujiVersion),
  );
  const bindings: SourceBinding[] = [];
  if (track)
    bindings.push({ sourceId: bigBang.fujiTrack, libraryId: track.id });
  if (version)
    bindings.push({ sourceId: bigBang.fujiVersion, libraryId: version.id });
  return bindings;
}
