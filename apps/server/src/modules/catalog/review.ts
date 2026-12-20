import type { Pool, PoolClient } from "pg";
import type { CatalogVideo } from "@atlas/shared/rules/catalog";
import { catalogIdPattern, fail } from "./model.js";
import { readSnapshot } from "./read.js";
import {
  songColumns,
  videoColumns,
  uploaderColumns,
  toVideo,
  toSong,
  toUploader,
  currentVersion,
  openReports,
} from "./repository.js";

async function related(client: PoolClient, videos: CatalogVideo[]) {
  const songIds = [
    ...new Set(videos.flatMap((v) => (v.songId ? [v.songId] : []))),
  ];
  const mids = [
    ...new Set(
      videos.flatMap((v) => (v.uploaderMid === null ? [] : [v.uploaderMid])),
    ),
  ];
  const songs = songIds.length
    ? (
        await client.query(
          `SELECT ${songColumns} FROM songs WHERE id=ANY($1) ORDER BY created_at,id`,
          [songIds],
        )
      ).rows.map(toSong)
    : [];
  const uploaders = mids.length
    ? (
        await client.query(
          `SELECT ${uploaderColumns} FROM uploaders WHERE mid=ANY($1) ORDER BY mid`,
          [mids],
        )
      ).rows.map(toUploader)
    : [];
  return { songs, uploaders };
}

/**
 * 审核队列：待入库和有未处理报错的资源，以及它们关联的歌曲、UP 主和报错。
 * 未审核的资源都在公开曲库里，网页从本地曲库取，这里不再重复返回。
 */
export function readReviewQueue(pool: Pool) {
  return readSnapshot(pool, async (client) => {
    const reports = await openReports(client);
    const reported = [...new Set(reports.map((r) => r.videoId))];
    const videos = (
      await client.query(
        `SELECT ${videoColumns} FROM videos WHERE status='pending' OR id=ANY($1)
       ORDER BY created_at,id`,
        [reported],
      )
    ).rows.map(toVideo);
    const { rows } = await client.query<{ songs: number; videos: number }>(
      `SELECT (SELECT count(*)::int FROM songs WHERE status='excluded') AS songs,
              (SELECT count(*)::int FROM videos WHERE status='rejected') AS videos`,
    );
    return {
      version: await currentVersion(client),
      videos,
      ...(await related(client, videos)),
      reports,
      excludedCounts: rows[0]!,
    };
  });
}

// 游标保留微秒和同一时刻的 ID，上一页末条已被恢复也能继续。
function cursor(after: string | undefined, kind: "song" | "video") {
  if (after === undefined) return [null, null];
  const [at, id, extra] = after.split("|");
  if (
    extra !== undefined ||
    !at ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ||
    !id ||
    !catalogIdPattern.test(id) ||
    !id.startsWith(kind === "song" ? "s_" : "v_")
  )
    throw fail(400, "排除列表游标无效");
  const date = new Date(at);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, -1) !== at.slice(0, -4)
  )
    throw fail(400, "排除列表游标无效");
  return [at, id];
}

/** 按排除时间倒序翻页读已排除的歌曲或资源；pageSize 只供测试改小 */
export function readExcluded(
  pool: Pool,
  kind: string | undefined,
  q: string,
  after?: string,
  pageSize = 100,
) {
  if (kind !== "song" && kind !== "video") throw fail(400, "请选择歌曲或资源");
  const [at, id] = cursor(after, kind);
  const song = kind === "song";
  return readSnapshot(pool, async (client) => {
    const { rows } = await client.query(
      `SELECT ${song ? songColumns : videoColumns},
              to_char(excluded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp
       FROM ${song ? "songs WHERE status='excluded'" : "videos WHERE status='rejected'"}
       AND ($1='' OR strpos(lower(title),lower($1))>0 ${song ? "" : "OR strpos(lower(part_title),lower($1))>0"})
       AND ($2::timestamptz IS NULL OR (excluded_at,id)<($2::timestamptz,$3::text))
       ORDER BY excluded_at DESC,id DESC LIMIT $4`,
      [q.trim(), at, id, pageSize + 1],
    );
    const page = rows.slice(0, pageSize);
    const last = page.at(-1);
    const nextCursor =
      rows.length > pageSize && last ? `${last.stamp}|${last.id}` : null;
    if (song)
      return { songs: page.map(toSong), videos: [], uploaders: [], nextCursor };
    const videos = page.map(toVideo);
    return { videos, ...(await related(client, videos)), nextCursor };
  });
}
