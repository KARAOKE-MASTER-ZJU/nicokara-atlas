import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  MetadataCatalog,
  MetadataProject,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";
import {
  review,
  emptyCatalog,
  idolmasterProject as project,
  sourceRef,
} from "@/modules/metadata/catalog.js";
import { validateCatalog } from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import type { Credit, SelectedSong, DirectoryRow } from "./types.js";
import { labels } from "./directory.js";

// 允许直接映射为子企划（subproject）的 8 个系列键集合
const recognizedSeries = new Set(Object.keys(labels));

/**
 * 将单条 Fuji 目录记录写入元数据目录；字段变化或同企划重名时自动登记待复核
 * @param catalog 目标元数据目录
 * @param project 所属企划信息
 * @param row Fuji 目录行数据
 * @param collectedAt 采集时间（ISO 字符串）
 * @returns 写入或更新后的曲目记录
 */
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
  // 已存在同 ID 曲目时检查核心字段漂移；新增曲目时检查同企划同名冲突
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

/**
 * 在目录中登记单个 Fuji 演唱者或组合并返回其稳定 ID
 * @param catalog 目标元数据目录
 * @param credit 演唱者或组合署名对象
 * @param song 所属选中歌曲
 * @param observedAt 采集时间
 * @returns 目录内的演唱者 ID
 */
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

/**
 * 将已选中的 Fuji 歌曲列表构造成通过校验的元数据目录（标记为歌曲级关联成员，非单次录音级）
 * @param songs 选中的歌曲列表
 * @param collectedAt 默认采集时间
 * @returns 校验通过的 MetadataCatalog
 */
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

/**
 * 生成带 UTF-8 BOM 的选曲 CSV 导出表（附带 CC BY-NC 4.0 许可署名）
 * @param songs 选中的歌曲列表
 * @returns CSV 文本内容
 */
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

/**
 * 将本轮 Fuji 选曲结果写出为 selected-songs.json、song-catalog.json 和 server-songs.csv
 * @param out 输出目录
 * @param songs 选中的歌曲列表
 * @param collectedAt 采集时间（ISO 字符串）
 * @returns 生成的元数据目录
 */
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
