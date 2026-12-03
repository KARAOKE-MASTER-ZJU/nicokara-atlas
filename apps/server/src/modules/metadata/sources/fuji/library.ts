import type { PoolClient } from "pg";
import {
  append as appendImportedTrack,
  sourceTrack,
} from "@atlas/shared/rules/import-review";
import {
  lockLibrary,
  replaceLockedLibrary,
} from "@/modules/library/repository.js";
import {
  validateLibrary,
  type LibraryData,
  type LibraryTag,
} from "@/modules/library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "@/modules/library/tags.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import { finalImportUpdates } from "@/modules/metadata/storage/import-stats.js";
import { key } from "@/modules/metadata/identity.js";
import {
  applyLlLibraryPolicy,
  bigBangSourceBindings,
} from "@/modules/metadata/reconcile/llfans-fuji.js";
import { persistReconciliation } from "@/modules/metadata/reconcile/references.js";
import {
  hasSourceId,
  removeTracksWithoutVideos,
} from "@/modules/metadata/reconcile/merge.js";
import { labels, excludedFujiSongIds } from "./directory.js";
import type { FujiSong } from "./types.js";

type ManualEdits = { songId: string; field: string }[];
function sourceTag(
  tags: LibraryTag[],
  id: string,
  name: string,
  category: string,
  scope: LibraryTag["scope"],
) {
  const existing =
    tags.find((t) => t.id === id) ??
    tags.find(
      (t) => t.name === name && t.category === category && t.scope === scope,
    );
  if (existing) {
    Object.assign(existing, { name, category, scope });
    return existing.id;
  }
  tags.push({ id, name, category, scope, aliases: [], status: "active" });
  return id;
}
function attribution(song: FujiSong) {
  return `来源：アイマス楽曲DB ふじわらはじめ ${song.sourceUrl}\nCC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n歌曲关联成员／组合名义，经结构化整理，不代表一个录音版本的完整阵容。`;
}
function updateTrack(
  library: LibraryData,
  song: FujiSong,
  previous: FujiSong | undefined,
  project: string,
  edits: ManualEdits,
) {
  const seriesName = labels[song.musicType];
  if (!seriesName)
    throw Error("Unsupported Idolmaster music_type: " + song.musicType);
  const series = sourceTag(
    library.tags,
    "fujiwarahaji:series:" + song.musicType,
    seriesName,
    "系列与组合",
    "track",
  );
  const id = "fujiwarahaji:music:" + song.songId;
  const track = sourceTrack(library, id);
  if (!track)
    return {
      track: appendImportedTrack(library, {
        id,
        title: song.title,
        aliases: [],
        note: attribution(song),
        tagIds: [project, series],
      }),
      added: true,
    };
  // Compare against the last imported value so a curator's edit takes precedence.
  if (previous && track.title === previous.title) track.title = song.title;
  else if (track.title !== song.title)
    edits.push({ songId: song.songId, field: "title" });
  const manualTags = track.tagIds.filter(
    (tag) =>
      !tag.startsWith("fujiwarahaji:series:") &&
      !tag.startsWith("fujiwarahaji:unit:"),
  );
  track.tagIds = [...new Set([...manualTags, project, series])];
  return { track, added: false };
}
function singers(song: FujiSong) {
  return song.credits.map((credit) => credit.name).join("、");
}
function updateVersion(
  library: LibraryData,
  song: FujiSong,
  previous: FujiSong | undefined,
  trackId: string,
  edits: ManualEdits,
) {
  const id = "fujiwarahaji:associated:" + song.songId;
  const displayName = singers(song);
  const tags = song.credits.map((p) =>
    sourceTag(
      library.tags,
      "performer-fuji:" + key(p.type, p.tax_id ?? p.name),
      p.name,
      "performer",
      "songVersion",
    ),
  );
  const version = library.versions.find((v) => hasSourceId(v, id));
  if (!version) {
    library.versions.push({
      id,
      trackId,
      displayName,
      note:
        song.kind +
        "\n" +
        attribution(song) +
        "\n依据：" +
        song.sourceUrls.join("；"),
      tagIds: tags,
    });
    return true;
  }
  if (previous && version.displayName === singers(previous)) {
    version.displayName = displayName;
    const manual = version.tagIds.filter(
      (tag) => library.tags.find((t) => t.id === tag)?.category !== "performer",
    );
    version.tagIds = [...new Set([...manual, ...tags])];
  } else if (version.displayName !== displayName)
    edits.push({ songId: song.songId, field: "singers" });
  return false;
}

export function applyFujiLibraryPolicy(library: LibraryData) {
  const excluded = new Set(
    [...excludedFujiSongIds].map((id) => "fujiwarahaji:music:" + id),
  );
  const result = removeTracksWithoutVideos(
    library,
    excluded,
    "Excluded Fuji song acquired resources; review before deletion",
  );
  library.tracks = result.library.tracks;
  library.versions = result.library.versions;
  for (const track of library.tracks)
    if (track.additionalIds)
      track.additionalIds = track.additionalIds.filter(
        (id) => !excluded.has(id),
      );
  return {
    removedTracks: result.removedTracks,
    removedVersions: result.removedVersions,
  };
}
export function mergeFujiLibrary(
  current: LibraryData,
  songs: FujiSong[],
  previous: FujiSong[] = [],
) {
  const draft = structuredClone(current);
  const prior = new Map(previous.map((song) => [String(song.songId), song]));
  const incoming = new Set(songs.map((song) => song.songId));
  const sourceRemovedIds = previous
    .filter(
      (s) =>
        !excludedFujiSongIds.has(String(s.songId)) && !incoming.has(s.songId),
    )
    .map((s) => s.songId);
  const manualOverrides: ManualEdits = [];
  for (const tag of draft.tags)
    if (tag.id.startsWith("llfans:series:")) tag.category = "系列与组合";
  const project = sourceTag(
    draft.tags,
    "metadata-project:idolmaster",
    "アイドルマスター",
    "企划",
    "track",
  );
  let addedTracks = 0;
  let addedVersions = 0;
  for (const song of songs) {
    if (excludedFujiSongIds.has(String(song.songId))) continue;
    const previousSong = prior.get(song.songId);
    const { track, added } = updateTrack(
      draft,
      song,
      previousSong,
      project,
      manualOverrides,
    );
    if (added) addedTracks++;
    if (updateVersion(draft, song, previousSong, track.id, manualOverrides))
      addedVersions++;
  }
  const { library, report: policy } = applyLlLibraryPolicy(draft);
  const fujiPolicy = applyFujiLibraryPolicy(library);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  const changes = finalImportUpdates(current, library);
  return {
    library: validateLibrary(library),
    report: {
      addedTracks,
      addedVersions,
      updatedTracks: changes.updatedTracks,
      updatedVersions: changes.updatedVersions,
      manualOverrides,
      sourceRemovedIds,
      policy,
      fujiPolicy,
      trackChanges: changes.trackChanges,
      versionChanges: changes.versionChanges,
    },
  };
}
export async function importFujiLibrary(client: PoolClient, songs: FujiSong[]) {
  const current = await lockLibrary(client);
  if (!current) throw Error("Missing production library");
  const prior = await client.query<{ source_data: { fuji?: FujiSong } }>(
    "SELECT source_data FROM metadata_entities WHERE project_id='idolmaster' AND kind='track'",
  );
  const previous = prior.rows
    .map((row) => row.source_data.fuji)
    .filter((song): song is FujiSong => Boolean(song));
  const { library, report } = mergeFujiLibrary(current.data, songs, previous);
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
    totalFujiSongs: library.tracks.filter((t) =>
      t.id.startsWith("fujiwarahaji:music:"),
    ).length,
  };
}
