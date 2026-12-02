import type {
  CatalogSnapshot,
  Resource,
  Song,
  SongVersion,
  Tag,
} from "./model.ts";

const tagScopes = new Set(["track", "songVersion", "video", "custom"]);
const vocalTags = [
  { id: "live", name: "LIVE", category: "视频类型", scope: "video" },
  { id: "on", name: "On Vocal", category: "人声", scope: "video" },
  { id: "off", name: "Off Vocal", category: "人声", scope: "video" },
  {
    id: "vocal-unmarked",
    name: "未标注Vocal",
    category: "人声",
    scope: "video",
  },
  {
    id: "vocal-pending-confirmation",
    name: "Vocal待确认",
    category: "人声",
    scope: "video",
  },
  { id: "custom-time-anomaly", name: "时间异常", scope: "video" },
] as const satisfies readonly Tag[];

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

function records(
  value: unknown,
): value is (Record<string, unknown> & { id: string })[] {
  const ids = new Set<string>();
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (
        !object(entry) ||
        typeof entry.id !== "string" ||
        !entry.id ||
        ids.has(entry.id)
      )
        return false;
      ids.add(entry.id);
      return true;
    })
  );
}

export function parseCatalog(
  value: unknown,
  source: "library" | "seed" = "library",
): CatalogSnapshot {
  if (!object(value)) throw new Error("未读取到曲库数据");
  const seed = source === "seed";
  const { tracks, versions, videos } = value;
  const tags = seed ? value.performerTags : value.tags;
  if (
    !records(tags) ||
    !tags.every(
      (tag) => typeof tag.name === "string" && tagScopes.has(String(tag.scope)),
    ) ||
    !records(tracks) ||
    !tracks.every(
      (track) =>
        typeof track.title === "string" &&
        strings(track.aliases) &&
        strings(track.tagIds),
    ) ||
    !records(versions) ||
    !versions.every(
      (version) =>
        typeof version.trackId === "string" &&
        typeof version.displayName === "string" &&
        strings(version.tagIds),
    ) ||
    !records(videos) ||
    !videos.every(
      (video) =>
        typeof video.songVersionId === "string" &&
        typeof video.title === "string" &&
        typeof video.url === "string" &&
        strings(video.tagIds),
    )
  )
    throw new Error("曲库数据格式不正确");
  const trackIds = new Set(tracks.map((track) => track.id)),
    versionIds = new Set(versions.map((version) => version.id));
  if (
    versions.some((version) => !trackIds.has(String(version.trackId))) ||
    videos.some((video) => !versionIds.has(String(video.songVersionId)))
  )
    throw new Error("曲库记录的关联不完整");
  return catalogForReading(
    {
      tags: tags as unknown as Tag[],
      tracks: tracks as unknown as Song[],
      versions: versions as unknown as SongVersion[],
      videos: videos as unknown as Resource[],
    },
    seed,
  );
}

// Display derived labels without mutating the source snapshot or browser storage.
export function catalogForReading(
  snapshot: CatalogSnapshot,
  seed = false,
): CatalogSnapshot {
  const tags = new Map(snapshot.tags.map((tag) => [tag.id, tag]));
  for (const tag of vocalTags) {
    if (tags.has(tag.id)) continue;
    if (seed || (tag.id !== "live" && tag.id !== "custom-time-anomaly"))
      tags.set(tag.id, tag);
  }
  const unrecorded = tags.get("unrecorded");
  tags.set("unrecorded", {
    ...unrecorded,
    id: "unrecorded",
    scope: "track",
    name: unrecorded?.userEdited ? unrecorded.name : "未收录",
    category: unrecorded?.userEdited ? unrecorded.category : "收录状态",
  });
  const project = tags.get("metadata-project:idolmaster");
  if (project && !project.userEdited)
    tags.set(project.id, { ...project, name: "アイドルマスター", aliases: [] });

  const redirects = new Map(
    [...tags.values()].flatMap((tag) =>
      tag.mergedInto ? [[tag.id, tag.mergedInto] as const] : [],
    ),
  );
  const recordedVersions = new Set(
    snapshot.videos.map((video) => video.songVersionId),
  );
  const recordedSongs = new Set(
    snapshot.versions
      .filter((version) => recordedVersions.has(version.id))
      .map((version) => version.trackId),
  );

  function canonicalId(id: string) {
    const seen = new Set<string>();
    for (
      let to = redirects.get(id);
      to && !seen.has(id);
      to = redirects.get(id)
    ) {
      seen.add(id);
      id = to;
    }
    return id;
  }

  function labels(ids: readonly string[]) {
    return [...new Set(ids.map(canonicalId))];
  }

  const videos = snapshot.videos.map((video) => {
    const uid = String(video.uploaderId ?? "");
    const ids = labels(video.tagIds);
    if (/^[1-9]\d*$/.test(uid)) {
      const id = "uploader-" + uid;
      if (!tags.has(id))
        tags.set(id, {
          id,
          name: video.uploader || "UID " + uid,
          scope: "video",
          category: "UP主",
        });
      const canonical = canonicalId(id);
      if (!ids.includes(canonical)) ids.push(canonical);
    }
    return { ...video, tagIds: ids };
  });

  return {
    tags: [...tags.values()],
    tracks: snapshot.tracks.map((track) => {
      const ids = track.tagIds.filter((id) => id !== "unrecorded");
      if (!recordedSongs.has(track.id)) ids.push("unrecorded");
      return { ...track, tagIds: labels(ids) };
    }),
    versions: snapshot.versions.map((version) => ({
      ...version,
      tagIds: labels(version.tagIds),
    })),
    videos,
  };
}
