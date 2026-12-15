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

interface Candidate<T extends Song> extends SongNameMatch {
  song: T;
  artist: boolean;
  alias: boolean;
}

const priority = { complete: 0, partial: 1, kanaTypo: 2 };

function compare(a: Candidate<Song>, b: Candidate<Song>) {
  return (
    priority[a.quality] - priority[b.quality] ||
    Number(b.artist) - Number(a.artist) ||
    b.length - a.length ||
    Number(a.alias) - Number(b.alias)
  );
}

function prepare<T extends Song>(songs: readonly T[]) {
  return songs
    .filter((song) => song.status !== "excluded")
    .map((song) => ({
      song,
      names: [song.title, ...song.aliases].map(prepareSongName),
      artists: song.artists.map(compact).filter(Boolean),
    }));
}

/** 第一次查候选时才整理曲库，同一标题只匹配一次。 */
export function candidateLookup<T extends Song>(songs: readonly T[]) {
  let catalog: ReturnType<typeof prepare<T>> | undefined;
  const cache = new Map<string, T[]>();
  return (title: string) => {
    const previous = cache.get(title);
    if (previous) return previous;
    catalog ??= prepare(songs);
    const match = songTitleMatcher(title);
    const body = compact(title);
    const hits: Candidate<T>[] = [];
    for (const { song, names, artists } of catalog) {
      let best: Candidate<T> | undefined;
      for (const name of names) {
        const hit = match(name);
        if (!hit) continue;
        const candidate = {
          ...hit,
          song,
          artist: artists.some((credit) => body.includes(credit)),
          alias: hit.name !== song.title,
        };
        if (!best || compare(candidate, best) < 0) best = candidate;
      }
      if (best) hits.push(best);
    }
    // 稳定排序让同分歌曲保留曲库顺序。
    const result = hits
      .sort(compare)
      .slice(0, 5)
      .map((hit) => hit.song);
    cache.set(title, result);
    return result;
  };
}
