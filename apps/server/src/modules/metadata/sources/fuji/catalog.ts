import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  MetadataCatalog,
  MetadataProject,
  MetadataTrack,
} from "../../../../domains/metadata/catalog.js";
import {
  review,
  emptyCatalog,
  idolmasterProject as project,
  sourceRef,
} from "../../../../domains/metadata/rules/model.js";
import { validateCatalog } from "../../../../domains/metadata/metadata.js";
import { key } from "../../identity.js";
import { atomicJson } from "../../collection/snapshot-files.js";
import type { Credit, SelectedSong, DirectoryRow } from "./types.js";
import { labels } from "./directory.js";

const recognizedSeries = new Set(Object.keys(labels));

export function addTrack(
  catalog: MetadataCatalog,
  project: MetadataProject,
  row: DirectoryRow,
  collectedAt: string,
) {
  if (!row.name || row.song_id == null || !row.link)
    throw new Error("Invalid music directory row");
  const id = `${project.source}:music:${row.song_id}`;
  const previous = catalog.tracks.find((t) => t.id === id);
  const track: MetadataTrack = {
    id,
    projectId: project.id,
    subproject: recognizedSeries.has(row.music_type) ? row.music_type : null,
    title: row.name,
    aliases: null,
    language: null,
    songType: row.music_type === "cover" ? "cover" : null,
    sourceType: row.music_type || null,
    source: sourceRef(project, `music:${row.song_id}`, row.link, collectedAt),
  };
  if (previous) {
    for (const field of ["title", "subproject", "songType"] as const)
      if (previous[field] !== track[field])
        review(catalog, "source_field_changed", {
          trackId: id,
          field,
          previous: previous[field],
          incoming: track[field],
        });
    Object.assign(previous, track);
  } else {
    for (const candidate of catalog.tracks.filter(
      (t) => t.projectId === project.id && t.title === track.title,
    ))
      review(catalog, "possible_duplicate_track", {
        trackIds: [candidate.id, id].sort(),
        title: track.title,
      });
    catalog.tracks.push(track);
  }
  return track;
}

function performerId(
  catalog: MetadataCatalog,
  credit: Credit,
  song: SelectedSong,
  observedAt: string,
) {
  const id =
    credit.tax_id != null
      ? `fujiwarahaji:${credit.type ?? "idol"}:${credit.tax_id}`
      : "fujiwarahaji:local-performer:" + key(credit.name);
  if (!catalog.performers.some((person) => person.id === id))
    catalog.performers.push({
      id,
      projectId: project.id,
      name: credit.name,
      kind: credit.type === "unit" ? "group" : "person",
      cv: credit.cv ?? null,
      source: sourceRef(
        project,
        credit.tax_id != null
          ? `${credit.type}:${credit.tax_id}`
          : "local-name:" + credit.name,
        credit.link ?? song.sourceUrl,
        observedAt,
      ),
    });
  return id;
}
function makeCatalog(songs: SelectedSong[], collectedAt: string) {
  const catalog = emptyCatalog();
  catalog.projects = [project];
  for (const song of songs) {
    const at = song.collectedAt ?? collectedAt;
    const track = addTrack(
      catalog,
      project,
      {
        song_id: song.songId,
        name: song.title,
        music_type: song.musicType,
        link: song.sourceUrl,
      },
      at,
    );
    Object.assign(track, { songType: "original", fuji: song });
    const performers = song.credits.map((credit) =>
      performerId(catalog, credit, song, at),
    );
    const version = {
      id: "fujiwarahaji:associated:" + song.songId,
      trackId: track.id,
      projectId: project.id,
      performerIds: [...new Set(performers)],
      songType: "original" as const,
      variant: [],
      fuji: song,
      recordingLevel: false,
      localKey: "local:song-associated:" + song.songId,
      sources: [
        sourceRef(
          project,
          "music:" + song.songId + ":associated-members",
          song.sourceUrl,
          at,
        ),
      ],
    };
    catalog.versions.push(version);
  }
  validateCatalog(catalog);
  return catalog;
}
function csv(songs: SelectedSong[]) {
  const headers = [
    "来源歌曲ID",
    "完整歌名",
    "系列",
    "歌手名称",
    "成员来源",
    "来源URL",
    "补充来源URL",
    "许可",
  ];
  const rows = songs.map((song) => [
    song.songId,
    song.title,
    song.series,
    song.credits.map((p) => p.name).join("、"),
    song.kind,
    song.sourceUrl,
    song.sourceUrls.join("；"),
    "アイマス楽曲DB ふじわらはじめ / CC BY-NC 4.0",
  ]);
  const quote = (value: unknown) =>
    '"' + String(value ?? "").replaceAll('"', '""') + '"';
  return (
    "\uFEFF" +
    [headers, ...rows].map((row) => row.map(quote).join(",")).join("\r\n") +
    "\r\n"
  );
}
export async function writeSelection(
  out: string,
  songs: SelectedSong[],
  collectedAt: string,
) {
  const catalog = makeCatalog(songs, collectedAt);
  await atomicJson(join(out, "selected-songs.json"), songs);
  await atomicJson(join(out, "song-catalog.json"), catalog);
  await writeFile(join(out, "server-songs.csv"), csv(songs));
  return catalog;
}
