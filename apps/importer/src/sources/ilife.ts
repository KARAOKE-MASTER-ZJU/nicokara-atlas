import { createHash } from "node:crypto";
import { readItunes, trackUrl, type Track } from "../itunes.ts";
import type { Collector, ImportSong } from "../model.ts";

const artistId = 1578837625;
const live = /コンサート|ツアー|\b(?:live|concert|tour|video album)\b/i;

// 发行盘会复收同一首歌，年份重录不另建歌。成员独唱则保留为不同演唱版本。
export function ilifeSongs(tracks: Track[]) {
  const songs = new Map<string, ImportSong>();
  for (const t of tracks) {
    if (t.artistId !== artistId) continue;
    const raw = t.trackName.trim();
    const name = raw.normalize("NFKC");
    if (
      /instrumental|off[ -]?vocal|ソロSE\)|(?:^|\s)SE$|\(with .* Voice ver\.\)|^overture$|\(live ver/i.test(
        name,
      )
    )
      continue;
    const version = raw.match(
      /\s*[（(](?:([^()（）]+?)\s*(?:ソロ曲|solo ver\.?)|20\d\d\s*(?:support\s+)?ver\.?)[）)]$/i,
    );
    const title = version ? raw.slice(0, version.index).trim() : raw;
    if (!title) continue;
    const artists = version?.[1]
      ? [version[1].trim()]
      : t.artistName.split(/\s+&\s+/);
    const key = title
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/g, "")
      .replace(/!$/, "");
    const group =
      "ilife:music:" +
      createHash("sha256").update(key).digest("hex").slice(0, 32);
    const ref =
      group +
      ":" +
      createHash("sha256")
        .update(JSON.stringify(artists))
        .digest("hex")
        .slice(0, 16);
    let song = songs.get(ref);
    if (!song) {
      song = {
        ref,
        group,
        title,
        artists,
        aliases: [],
        categories: [["iLiFE!"]],
        note: trackUrl(t),
      };
      songs.set(ref, song);
    }
    for (const alias of [title, raw]) {
      if (alias !== song.title && !song.aliases.includes(alias))
        song.aliases.push(alias);
    }
  }
  return [...songs.values()];
}

export const ilife: Collector = {
  source: "ilife",
  name: "iLiFE!",
  async collect(http, onProgress) {
    const tracks = await readItunes(http, [artistId], live, onProgress);
    const songs = ilifeSongs(tracks);
    if (!songs.length) throw new Error("iTunes 未读到 iLiFE! 的演唱曲目");
    return { source: "ilife", songs, reviews: [], failures: [] };
  },
};
