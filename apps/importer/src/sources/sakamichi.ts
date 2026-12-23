import type { Collector, ImportSong, Review } from "../model.ts";

// 坂道DB 将改名前的两个团独立列出。N46DB 则把它们收在后继团的曲目表中。
const groups = new Map([
  [1, "乃木坂46"],
  [2, "欅坂46"],
  [3, "けやき坂46"],
  [5, "日向坂46"],
  [6, "櫻坂46"],
]);
const pages = ["", "hinatazaka46/", "sakurazaka46/"];

function text(html: string) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();
}

function titleKey(title: string) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/’/g, "'")
    .replace(/剝/g, "剥")
    .replace(/欝/g, "鬱");
}

function song(
  ref: string,
  title: string,
  group: string,
  note: string,
): ImportSong {
  return {
    ref,
    title,
    artists: [group],
    aliases: [],
    group: null,
    categories: [["坂道系", group]],
    note,
  };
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
    const entry = song(
      "sakamichidb:music:" + id,
      title,
      group,
      "https://sakamichi-db.com/song/song-detail.php?id=" + id,
    );
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      text(m[1]),
    );
    // 末列在团体曲上仅为 Center，只有明确标为独唱时才附上成员署名。
    if (cells[1] === "ソロ" && cells[3] && cells[3] !== "-")
      entry.artists.push(cells[3]);
    songs.push(entry);
  }
  if (!songs.length) throw new Error("坂道DB 未读到曲目：" + group);
  return songs;
}

// N46DB 多数表格行没有 </tr>。同一 songcode 在不同团体的目录里可以重复。
function readN46(html: string, page: string, url: string) {
  const songs: ImportSong[] = [];
  for (const row of html.split(/<tr\b[^>]*>/i).slice(1)) {
    const link = row.match(
      /href="(\.\.\/(?:\.\.\/sakura\/|saka\/)?song\.php\?songcode=([\w-]+))"[^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!link) continue;
    const [, href, code, label] = link;
    const title = text(label);
    if (!title || /^(overture|未定|タイトル未定)$/i.test(title)) continue;
    let group = "乃木坂46";
    if (href.startsWith("../saka/")) group = "坂道選抜";
    else if (page === "hinatazaka46/") {
      const before = row.slice(0, row.indexOf(link[0]));
      group = before.includes("けやき坂46") ? "けやき坂46" : "日向坂46";
    } else if (page === "sakurazaka46/") {
      const date = row.match(/20\d\d\.\d\d\.\d\d/)?.[0];
      if (!date) throw new Error("N46DB 缺少发行日期：" + title);
      group = date < "2020.10.14" ? "欅坂46" : "櫻坂46";
    }
    const detail = new URL(href, url);
    const scope = detail.pathname.split("/").at(-2) || "nogizaka46";
    const entry = song(
      "n46db:" + scope + ":" + code,
      title,
      group,
      detail.href,
    );
    const latin = row
      .slice(row.indexOf(link[0]) + link[0].length)
      .match(/<i>([^<]+)<\/i>/i);
    if (latin && text(latin[1]) && titleKey(text(latin[1])) !== titleKey(title))
      entry.aliases.push(text(latin[1]));
    songs.push(entry);
  }
  if (!songs.length) throw new Error("N46DB 未读到曲目：" + url);
  return songs;
}

function mergeSakamichi(
  primary: ImportSong[],
  secondary: ImportSong[],
  known: ReadonlySet<string>,
) {
  const songs: ImportSong[] = [];
  const byTitle = new Map<string, ImportSong[]>();
  function add(entry: ImportSong) {
    const key = titleKey(entry.title);
    byTitle.set(key, [...(byTitle.get(key) ?? []), entry]);
    songs.push(entry);
  }
  primary.forEach(add);
  const reviews: Review[] = [];
  for (const entry of secondary) {
    const key = titleKey(entry.title);
    const group = entry.artists[0];
    const matches = (byTitle.get(key) ?? []).filter(
      (s) =>
        s.artists[0] === group ||
        // 欅坂的唱片也收录平假名欅坂的歌，两份歌单会重复列出。
        ([group, s.artists[0]].includes("欅坂46") &&
          [group, s.artists[0]].includes("けやき坂46")),
    );
    if (matches.length > 1) {
      reviews.push({
        ...entry,
        kind: "ambiguous_match",
        matches: matches.map((s) => s.ref),
      });
      continue;
    }
    const target = matches[0];
    if (!target) {
      add(entry);
      continue;
    }
    // 先在 N46DB 出现的新歌，在坂道DB 补录后也保留本站已用的编号。
    if (known.has(entry.ref)) target.ref = entry.ref;
    target.aliases = [
      ...new Set([...target.aliases, entry.title, ...entry.aliases]),
    ].filter((a) => a !== target.title);
    if (!target.note.includes(entry.note)) target.note += "\n" + entry.note;
  }
  return { songs, reviews };
}

export const sakamichi: Collector = {
  source: "sakamichi",
  name: "坂道系",
  alwaysKnown: true,
  async collect(http, onProgress, context) {
    const primary: ImportSong[] = [],
      secondary: ImportSong[] = [];
    let done = 0;
    const progress = () =>
      onProgress({ done: ++done, total: groups.size + pages.length });
    for (const [id, group] of groups) {
      const html = await http.text(
        "https://sakamichi-db.com/group/group-detail_songs.php?id=" + id,
      );
      primary.push(...readGroup(html, group));
      progress();
    }
    for (const page of pages) {
      const url = "https://n46db.com/" + page + "songs/all-songs-list.php";
      secondary.push(...readN46(await http.text(url), page, url));
      progress();
    }
    const known = (await context?.known?.("n46db:")) ?? new Set<string>();
    return {
      source: "sakamichi",
      ...mergeSakamichi(primary, secondary, known),
      failures: [],
    };
  },
};
