import type { Http, Progress } from "./model.ts";

export const itunesHost = "itunes.apple.com";

interface Album {
  collectionId: number;
  collectionName: string;
  releaseDate: string;
}
export interface Track extends Album {
  kind: string;
  artistId: number;
  artistName: string;
  trackId: number;
  trackName: string;
}

async function lookup<T>(
  http: Http,
  ids: number[],
  entity: "album" | "song",
  cacheDays?: number,
) {
  const url = `https://${itunesHost}/lookup?id=${ids.join(",")}&country=jp&entity=${entity}&limit=200&lang=ja_jp`;
  const { results } = await http.json<{ results: T[] }>(url, { cacheDays });
  if (!Array.isArray(results) || !results.length)
    throw new Error("iTunes 返回空目录：" + url);
  return results;
}

/** 日本区 Lookup 先查艺人的发行目录，再批量取各盘曲目，保留曲目的实际署名。 */
export async function readItunes(
  http: Http,
  artistIds: Iterable<number>,
  excludeAlbum: RegExp,
  onProgress: (progress: Progress) => void,
) {
  const albums = new Map<number, Album>();
  for (const id of artistIds) {
    const rows = await lookup<Album>(http, [id], "album");
    const records = rows.filter(
      (a) => a.collectionId && !excludeAlbum.test(a.collectionName),
    );
    if (!records.length) throw new Error("iTunes 未查到专辑：" + id);
    for (const a of records) albums.set(a.collectionId, a);
  }
  const entries: Track[] = [];
  // 按编号排序，减少新发行和热度排序变化造成的缓存失效。近期和预发行盘每天重查。
  const sorted = [...albums.values()].sort(
    (a, b) => a.collectionId - b.collectionId,
  );
  const total = Math.ceil(sorted.length / 8);
  onProgress({ done: 0, total });
  for (let i = 0; i < sorted.length; i += 8) {
    const batch = sorted.slice(i, i + 8);
    const old = batch.every(
      (a) => Date.parse(a.releaseDate) < Date.now() - 30 * 86400000,
    );
    const tracks = await lookup<Track>(
      http,
      batch.map((a) => a.collectionId),
      "song",
      old ? 30 : 1,
    );
    entries.push(
      ...tracks.filter(
        (t) => t.kind === "song" && !excludeAlbum.test(t.collectionName),
      ),
    );
    onProgress({ done: i / 8 + 1, total });
  }
  return entries;
}

export function trackUrl(t: Track) {
  return (
    "https://music.apple.com/jp/album/" + t.collectionId + "?i=" + t.trackId
  );
}
