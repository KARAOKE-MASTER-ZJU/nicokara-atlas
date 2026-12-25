import type { Collector, ImportSong } from "../model.ts";

// 坂道DB 将改名前的两个团独立列出。
const groups = new Map([
  [1, "乃木坂46"],
  [2, "欅坂46"],
  [3, "けやき坂46"],
  [5, "日向坂46"],
  [6, "櫻坂46"],
]);

function text(html: string) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();
}

function readGroup(html: string, group: string) {
  const songs: ImportSong[] = [];
  for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const match = row.match(
      /href="[^"]*\/song-detail\.php\?id=(\d+)"[^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!match) continue;
    const [, id, label] = match;
    const title = text(label);
    if (!title || /^overture$/i.test(title)) continue;
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      text(m[1]),
    );
    // 末列在团体曲上仅为 Center，只有明确标为独唱时才附上成员署名。
    const soloist = cells[1] === "ソロ" && cells[3] !== "-" ? cells[3] : "";
    songs.push({
      ref: "sakamichidb:music:" + id,
      title,
      artists: soloist ? [group, soloist] : [group],
      aliases: [],
      group: null,
      categories: [["坂道系", group]],
      note: "https://sakamichi-db.com/song/song-detail.php?id=" + id,
    });
  }
  if (!songs.length) throw new Error("坂道DB 未读到曲目：" + group);
  return songs;
}

export const sakamichi: Collector = {
  source: "sakamichi",
  name: "坂道系",
  async collect(http, onProgress) {
    const songs: ImportSong[] = [];
    let done = 0;
    for (const [id, group] of groups) {
      const html = await http.text(
        "https://sakamichi-db.com/group/group-detail_songs.php?id=" + id,
      );
      songs.push(...readGroup(html, group));
      onProgress({ done: ++done, total: groups.size });
    }
    return { source: "sakamichi", songs, reviews: [], failures: [] };
  },
};
