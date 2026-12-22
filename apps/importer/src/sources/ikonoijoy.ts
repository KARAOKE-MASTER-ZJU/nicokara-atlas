import { createHash } from "node:crypto";
import type { Collector, Http, ImportSong } from "../model.ts";

const indexUrl = "https://the0ries.com/ikonoijoycenter/";
const groups = new Map([
  [1273762750, "=LOVE"],
  [1477023494, "≠ME"],
  [1631260593, "≒JOY"],
  [1633045397, "イコノイジョイ"],
]);

interface Entry {
  title: string;
  artists: string[];
  url: string;
}

function plain(html: string) {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#0*39;/g, "'")
    .trim();
}

// 按团体章节归属，不能把 Center 列当演唱署名。只读以「曲名」开头的表，跳过销量表。
export function readSekai(html: string): Entry[] {
  const songs: Entry[] = [];
  for (const section of html.split(/<h2\b[^>]*>/i).slice(1)) {
    const heading = plain(section.split("</h2>")[0]).normalize("NFKC");
    const group = [...groups.values()].find((name) => heading.startsWith(name));
    if (!group) continue;
    const artists = heading.startsWith("=LOVE / ≠ME")
      ? ["=LOVE", "≠ME"]
      : [group];
    for (const [table] of section.matchAll(
      /<table\b[^>]*>[\s\S]*?<\/table>/gi,
    )) {
      if (!plain(table).startsWith("曲名")) continue;
      for (const [, cell] of table.matchAll(
        /<tr\b[^>]*>\s*<td\b[^>]*>([\s\S]*?)<\/td>/gi,
      )) {
        // 首列可能带有作词、成员、solo 等说明。链接只取锚文本。
        const anchor = cell.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
        let title = plain(
          anchor
            ? anchor[1].replace(/<br\s*\/?>/gi, " ")
            : cell.split(/<br| \(/i)[0],
        );
        if (!title || /^(タイトル未定|未定|曲名|Overture|TBD)$/i.test(title))
          continue;
        if (title === "BPM170の君") title = "BPM170の君へ";
        songs.push({ title, artists, url: indexUrl });
      }
    }
  }
  for (const name of groups.values()) {
    if (!songs.some((s) => s.artists.length === 1 && s.artists[0] === name))
      throw new Error("SEKAIWEEK 缺少曲目表：" + name);
  }
  return songs;
}

interface Album {
  collectionId: number;
  collectionName: string;
  releaseDate: string;
}
interface Track extends Album {
  kind: string;
  artistId: number;
  artistName: string;
  trackId: number;
  trackName: string;
}

const live =
  /イコノイフェス|特別公演|コンサート|ツアー|周年|you all are|\b(?:concert|tour|live|arena|video album)\b/i;
async function lookup<T>(
  http: Http,
  ids: number[],
  entity: "album" | "song",
  cacheDays?: number,
) {
  const url = `https://itunes.apple.com/lookup?id=${ids.join(",")}&country=jp&entity=${entity}&limit=200&lang=ja_jp`;
  const { results } = await http.json<{ results: T[] }>(url, { cacheDays });
  if (!Array.isArray(results) || !results.length)
    throw new Error("iTunes 返回空目录：" + url);
  return results;
}

function fromTrack(t: Track): Entry[] {
  const artist = groups.get(t.artistId);
  if (
    t.kind !== "song" ||
    !artist ||
    t.artistName.normalize("NFKC") !== artist ||
    live.test(t.collectionName)
  )
    return [];
  const title = t.trackName.replace(/\s*\(Full Size\)$/i, "").trim();
  if (
    !title ||
    /instrumental|off[ -]?vocal|^overture$|TV\s*(?:size|サイズ|ver)|from the first take|\(live ver/i.test(
      title,
    )
  )
    return [];
  return [
    {
      title,
      artists: [artist],
      url:
        "https://music.apple.com/jp/album/" +
        t.collectionId +
        "?i=" +
        t.trackId,
    },
  ];
}

// 数字单曲和专辑复收会分配不同 trackId，也可能先在曲目表出现。编号不依赖到达顺序。
function identity(entry: Entry) {
  const title = entry.title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\(feat\. dj alice\)/g, "feat. dj alice")
    .replace("届いてlove you♡", "届いてlove you")
    .replace(/[\s「」“”"・.,、。!?〜~]/gu, "");
  return (
    "ikonoijoy:music:" +
    createHash("sha256")
      .update(JSON.stringify([entry.artists, title]))
      .digest("hex")
      .slice(0, 32)
  );
}

export function mergeSongs(entries: Entry[]) {
  const songs = new Map<string, ImportSong>();
  for (const entry of entries) {
    const ref = identity(entry);
    const { title, artists, url } = entry;
    const previous = songs.get(ref);
    if (previous) {
      if (previous.title !== title && !previous.aliases.includes(title))
        previous.aliases.push(title);
      if (url === indexUrl && !previous.note.includes(indexUrl))
        previous.note += "\n" + url;
      continue;
    }
    songs.set(ref, {
      ref,
      title,
      artists,
      aliases: [],
      categories: artists.map((name) => ["符号系", name]),
      note: url,
      group: null,
    });
  }
  return [...songs.values()];
}

export const ikonoijoy: Collector = {
  source: "ikonoijoy",
  name: "符号系",
  async collect(http, onProgress) {
    const sekai = readSekai(await http.text(indexUrl));
    const albums = new Map<number, Album>();
    for (const id of groups.keys()) {
      const rows = await lookup<Album>(http, [id], "album");
      const records = rows.filter(
        (a) => a.collectionId && !live.test(a.collectionName),
      );
      if (!records.length) throw new Error("iTunes 未查到专辑：" + id);
      for (const a of records) albums.set(a.collectionId, a);
    }
    const entries: Entry[] = [];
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
      entries.push(...tracks.flatMap(fromTrack));
      onProgress({ done: i / 8 + 1, total });
    }
    if (!entries.length) throw new Error("iTunes 没有可收录的歌曲");
    return {
      source: "ikonoijoy",
      songs: mergeSongs([...entries, ...sekai]),
      reviews: [],
      failures: [],
    };
  },
};
