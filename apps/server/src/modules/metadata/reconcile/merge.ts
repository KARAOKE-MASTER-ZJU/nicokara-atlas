import type {
  LibraryData,
  LibraryTrack,
  LibraryVersion,
} from "@/modules/library/model.js";

export interface ItemRemap {
  from: string;
  to: string;
}

export interface LibraryPolicyReport {
  removedTracks: string[];
  removedVersions: string[];
  mergedTracks: string[];
  mergedVersions: string[];
  itemRemaps: ItemRemap[];
}

type Identified = { id: string; additionalIds?: string[] };

export function hasSourceId(record: Identified, id: string): boolean {
  return record.id === id || record.additionalIds?.includes(id) === true;
}

export function retainSourceIds(record: Identified, ids: string[]): string[] {
  return [...new Set([...(record.additionalIds ?? []), ...ids])].filter(
    (id) => id !== record.id,
  );
}

export function mergeNotes(first?: string, second?: string): string {
  return [...new Set([first, second].filter(Boolean))].join("\n\n");
}

/** 按已确认的曲目 ID 删除曲目及所属演唱版本。只要其中一个版本仍挂着视频就终止整次删除，并给出调用方传入的原因。 */
export function removeTracksWithoutVideos(
  library: LibraryData,
  ids: ReadonlySet<string>,
  refusal: string,
) {
  const removedTracks = library.tracks
    .filter((track) => ids.has(track.id))
    .map((track) => track.id);
  const removedIds = new Set(removedTracks);
  const removedVersions = library.versions
    .filter((version) => removedIds.has(version.trackId))
    .map((version) => version.id);
  if (!removedTracks.length) return { library, removedTracks, removedVersions };
  const versionIds = new Set(removedVersions);
  if (library.videos.some((video) => versionIds.has(video.songVersionId)))
    throw new Error(refusal);
  return {
    library: {
      ...library,
      tracks: library.tracks.filter((track) => !ids.has(track.id)),
      versions: library.versions.filter(
        (version) => !versionIds.has(version.id),
      ),
    },
    removedTracks,
    removedVersions,
  };
}

/** 合并已确认是同一作品的两条曲目。保留 keep 的 ID，把 absorb 的演唱版本移过去，保留旧记录，并返回供数据库迁移引用的 ID 对照。 */
export function mergeConfirmedTracks(
  library: LibraryData,
  keep: LibraryTrack,
  absorb: LibraryTrack,
) {
  const merged: LibraryTrack = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      absorb.id,
      ...(absorb.additionalIds ?? []),
    ]),
    aliases: [
      ...new Set([...keep.aliases, ...absorb.aliases, absorb.title]),
    ].filter((name) => name !== keep.title),
    tagIds: [...new Set([...keep.tagIds, ...absorb.tagIds])],
    note: mergeNotes(keep.note, absorb.note),
    mergedTrackRecords: [
      ...(keep.mergedTrackRecords ?? []),
      structuredClone(absorb),
    ],
  };
  const result = {
    ...library,
    tracks: library.tracks
      .filter((track) => track.id !== absorb.id)
      .map((track) => (track.id === keep.id ? merged : track)),
    versions: library.versions.map((version) =>
      version.trackId === absorb.id
        ? { ...version, trackId: keep.id }
        : version,
    ),
  };
  return {
    library: result,
    kept: merged,
    remap: { from: absorb.id, to: keep.id },
  };
}

/** 合并同一录音的两个演唱版本，把视频改挂到保留版本。返回新曲库、保留的版本和旧 ID 到新 ID 的对照。 */
export function mergeConfirmedVersions(
  library: LibraryData,
  keep: LibraryVersion,
  absorb: LibraryVersion,
) {
  const merged: LibraryVersion = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      absorb.id,
      ...(absorb.additionalIds ?? []),
    ]),
    tagIds: [...new Set([...keep.tagIds, ...absorb.tagIds])],
    note: mergeNotes(keep.note, absorb.note),
    mergedVersionRecords: [
      ...(keep.mergedVersionRecords ?? []),
      structuredClone(absorb),
    ],
  };
  const result = {
    ...library,
    versions: library.versions
      .filter((version) => version.id !== absorb.id)
      .map((version) => (version.id === keep.id ? merged : version)),
    videos: library.videos.map((video) =>
      video.songVersionId === absorb.id
        ? { ...video, songVersionId: keep.id }
        : video,
    ),
  };
  return {
    library: result,
    kept: merged,
    remap: { from: absorb.id, to: keep.id },
  };
}
