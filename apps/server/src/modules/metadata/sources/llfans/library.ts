import type { PoolClient } from "pg";
import {
  append as appendImportedTrack,
  sourceTrack,
} from "@atlas/shared/rules/import-review";
import {
  lockLibrary,
  replaceLockedLibrary,
} from "@/modules/library/repository.js";
import { validateLibrary } from "@/modules/library/model.js";
import type { LibraryData, LibraryTag } from "@/modules/library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "@/modules/library/tags.js";
import { finalImportUpdates } from "@/modules/metadata/storage/import-stats.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import {
  applyLlLibraryPolicy,
  bigBangSourceBindings,
  excludedLlSongs,
} from "@/modules/metadata/reconcile/llfans-fuji.js";
import { hasSourceId } from "@/modules/metadata/reconcile/merge.js";
import { persistReconciliation } from "@/modules/metadata/reconcile/references.js";
import { splitLlFansSingers, llFansSingerKey } from "./credits.js";

export interface LlSong {
  song_id: string;
  title: string;
  series: { id: string | number; name: string | null }[];
  performer: { name: string };
}
type Overrides = { song_id: string; field: string }[];

function sourceTag(
  tags: LibraryTag[],
  id: string,
  name: string,
  category: string,
  scope: LibraryTag["scope"],
): string {
  const existing = tags.find((tag) => tag.id === id);
  if (existing) Object.assign(existing, { name, category, scope });
  else tags.push({ id, name, category, scope, aliases: [], status: "active" });
  return id;
}

function updateTrack(
  library: LibraryData,
  song: LlSong,
  previous: LlSong | undefined,
  project: string,
  overrides: Overrides,
) {
  const id = "llfans:track:" + song.song_id;
  const series = song.series.map((item) =>
    sourceTag(
      library.tags,
      "llfans:series:" + item.id,
      item.name!,
      "系列与组合",
      "track",
    ),
  );
  const existing = sourceTrack(library, id);
  if (!existing) {
    const track = appendImportedTrack(library, {
      id,
      title: song.title,
      aliases: [],
      note: "",
      tagIds: [project, ...series],
    });
    return { track, added: true };
  }
  // If the library differs from the previous source, the user's title wins.
  if (!previous || existing.title === previous.title)
    existing.title = song.title;
  else if (existing.title !== song.title)
    overrides.push({ song_id: song.song_id, field: "title" });
  existing.tagIds = [
    ...new Set([
      ...existing.tagIds.filter((id) => !id.startsWith("llfans:series:")),
      project,
      ...series,
    ]),
  ];
  return { track: existing, added: false };
}

function performerTags(library: LibraryData, displayName: string): string[] {
  return splitLlFansSingers(displayName).map((name) => {
    const matching = library.tags.find(
      (tag) =>
        tag.scope === "songVersion" &&
        tag.category === "performer" &&
        tag.name === name,
    );
    return (
      matching?.id ||
      sourceTag(
        library.tags,
        "performer-llfans:" + llFansSingerKey(name),
        name,
        "performer",
        "songVersion",
      )
    );
  });
}

function updateVersion(
  library: LibraryData,
  trackId: string,
  song: LlSong,
  previous: LlSong | undefined,
  overrides: Overrides,
): boolean {
  // The selected source version can change. Resources belong to this stable library ID.
  const id = "llfans:selected:" + song.song_id;
  const version = library.versions.find((item) => hasSourceId(item, id));
  const name = song.performer.name;
  const singers = performerTags(library, name);
  if (!version) {
    library.versions.push({
      id,
      trackId,
      displayName: name,
      note: "",
      tagIds: singers,
    });
    return true;
  }
  if (!previous || version.displayName === previous.performer.name) {
    version.displayName = name;
    const nonPerformers = version.tagIds.filter(
      (id) =>
        library.tags.find((tag) => tag.id === id)?.category !== "performer",
    );
    version.tagIds = [...new Set([...nonPerformers, ...singers])];
  } else if (version.displayName !== name) {
    overrides.push({ song_id: song.song_id, field: "performer" });
  }
  return false;
}

function sortLlTracks(tracks: LibraryData["tracks"]) {
  const belongsToLl = (track: LibraryData["tracks"][number]) =>
    /^llfans:track:\d+$/.test(track.id);
  const ordered = tracks
    .filter(belongsToLl)
    .sort(
      (a, b) => Number(a.id.split(":").at(-1)) - Number(b.id.split(":").at(-1)),
    );
  let next = 0;
  // Use only existing LL slots so an update does not reorder other projects.
  return tracks.map((track) => (belongsToLl(track) ? ordered[next++] : track));
}

export function mergeLlFansLibrary(
  current: LibraryData,
  selected: LlSong[],
  previous: LlSong[] = [],
) {
  const draft = structuredClone(current);
  const prior = new Map(previous.map((song) => [String(song.song_id), song]));
  const incoming = new Set(selected.map((song) => song.song_id));
  const sourceRemovedIds = previous
    .filter(
      (song) =>
        !excludedLlSongs.has(String(song.song_id)) &&
        !incoming.has(song.song_id),
    )
    .map((song) => song.song_id);
  const manualOverrides: Overrides = [];
  const project = sourceTag(
    draft.tags,
    "metadata-project:love-live",
    "Love Live!",
    "企划",
    "track",
  );
  let addedTracks = 0;
  let addedVersions = 0;
  for (const song of [...selected].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  )) {
    if (excludedLlSongs.has(String(song.song_id))) continue;
    const previousSong = prior.get(song.song_id);
    const { track, added } = updateTrack(
      draft,
      song,
      previousSong,
      project,
      manualOverrides,
    );
    if (added) addedTracks++;
    if (updateVersion(draft, track.id, song, previousSong, manualOverrides))
      addedVersions++;
  }
  draft.tracks = sortLlTracks(draft.tracks);
  const { library, report: policy } = applyLlLibraryPolicy(draft);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  // Count the committed result: the joint-recording rule can undo an intermediate change.
  const updates = finalImportUpdates(current, library);
  const report = {
    addedTracks,
    updatedTracks: updates.updatedTracks,
    addedVersions,
    updatedVersions: updates.updatedVersions,
    manualOverrides,
    sourceRemovedIds,
    policy,
    trackChanges: updates.trackChanges,
    versionChanges: updates.versionChanges,
  };
  return { library: validateLibrary(library), report };
}

export async function importLlFansLibrary(
  client: PoolClient,
  selected: LlSong[],
) {
  const current = await lockLibrary(client);
  if (!current) throw Error("Missing production library");
  const { rows } = await client.query<{ source_data: { llfans?: LlSong } }>(
    "SELECT source_data FROM metadata_entities WHERE kind='track' AND project_id='love-live'",
  );
  const previous = rows.flatMap((row) =>
    row.source_data.llfans ? [row.source_data.llfans] : [],
  );
  const { library, report } = mergeLlFansLibrary(
    current.data,
    selected,
    previous,
  );
  const changed = JSON.stringify(library) !== JSON.stringify(current.data);
  await persistReconciliation(
    client,
    report.policy,
    bigBangSourceBindings(library),
  );
  if (changed) await replaceLockedLibrary(client, current, library);
  const resourceSearch = await queueImportedSongs(
    client,
    current.data,
    library,
  );
  return {
    ...report,
    changed,
    resourceSearch,
    totalLlSongs: library.tracks.filter((track) =>
      track.id.startsWith("llfans:track:"),
    ).length,
  };
}
