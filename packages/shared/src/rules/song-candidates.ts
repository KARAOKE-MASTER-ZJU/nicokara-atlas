import type { CatalogSong } from "./catalog.js";
import {
  compact,
  prepareSongName,
  songTitleMatcher,
  type SongNameMatch,
} from "./search-rules.js";

type Song = Pick<CatalogSong, "id" | "title" | "aliases" | "artists"> & {
  readonly status?: CatalogSong["status"];
};

interface TitleHit<T extends Song> extends SongNameMatch {
  song: T;
  order: number;
  artists: string[];
}

interface Candidate<T extends Song> extends TitleHit<T> {
  fromPart: boolean;
  artist: boolean;
}

const priority = { complete: 0, partial: 1, kanaTypo: 2 };

function compare(a: Candidate<Song>, b: Candidate<Song>) {
  return (
    priority[a.quality] - priority[b.quality] ||
    (a.quality === "complete" ? Number(b.fromPart) - Number(a.fromPart) : 0) ||
    Number(b.artist) - Number(a.artist) ||
    b.length - a.length ||
    b.originalLength - a.originalLength ||
    Number(a.name !== a.song.title) - Number(b.name !== b.song.title) ||
    a.order - b.order
  );
}

function prepare<T extends Song>(songs: readonly T[]) {
  return songs
    .filter((song) => song.status !== "excluded")
    .map((song, order) => ({
      song,
      order,
      names: [song.title, ...song.aliases].map(prepareSongName),
      artists: song.artists.map(compact).filter(Boolean),
    }));
}

/** 同一标题只扫一次曲库。缓存全部命中，合并两个标题后再取前五。 */
export function candidateLookup<T extends Song>(songs: readonly T[]) {
  let catalog: ReturnType<typeof prepare<T>> | undefined;
  const cache = new Map<string, { body: string; hits: TitleHit<T>[] }>();
  function lookup(title: string) {
    const previous = cache.get(title);
    if (previous) return previous;
    catalog ??= prepare(songs);
    const match = songTitleMatcher(title);
    const hits: TitleHit<T>[] = [];
    for (const { song, order, names, artists } of catalog) {
      for (const name of names) {
        const hit = match(name);
        if (hit) hits.push({ ...hit, song, order, artists });
      }
    }
    const result = { body: compact(title), hits };
    cache.set(title, result);
    return result;
  }

  return (title: string, partTitle = "") => {
    const main = lookup(title);
    const part = partTitle ? lookup(partTitle) : null;
    const best = new Map<string, Candidate<T>>();
    // 署名可以出现在任一标题里，但曲名和署名都不能横跨两个标题。
    function collect(hits: TitleHit<T>[], fromPart: boolean) {
      for (const hit of hits) {
        const candidate = {
          ...hit,
          fromPart,
          artist: hit.artists.some(
            (credit) =>
              main.body.includes(credit) || part?.body.includes(credit),
          ),
        };
        const previous = best.get(hit.song.id);
        if (!previous || compare(candidate, previous) < 0)
          best.set(hit.song.id, candidate);
      }
    }
    collect(main.hits, false);
    if (part) collect(part.hits, true);
    return [...best.values()]
      .sort(compare)
      .slice(0, 5)
      .map((hit) => hit.song);
  };
}
