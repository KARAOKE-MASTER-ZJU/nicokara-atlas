import { parentOf } from "./categories.ts";
import type { Category, Song } from "./model.ts";

/** 多项演唱者统一以「 / 」连接，避免名字自带顿号时产生歧义 */
export const ARTIST_SEPARATOR = " / ";

export function formatArtists(artists: readonly string[]) {
  return artists.join(ARTIST_SEPARATOR);
}

/**
 * 歌曲卡片副标题：演唱者 · 分类（只列最下层）
 * 演唱者以「 / 」分隔，超过三位时简写为前三位加「 等」
 */
export function songCredits(
  song: Song,
  categories: ReadonlyMap<string, Category>,
) {
  const performers = song.artists;
  const full = formatArtists(performers);
  const shown = performers.slice(0, 3);
  const more = performers.length > 3;
  const short = formatArtists(shown) + (more ? " 等" : "");
  const linked = song.categoryIds.filter((id) => categories.has(id));
  // 歌曲通常挂在分类路径的每一层上，只显示最下面的那层（上级不重复显示）
  const parents = new Set(linked.map((id) => parentOf(id, categories)));
  const series = [
    ...new Set(
      linked
        .filter((id) => !parents.has(id))
        .map((id) => categories.get(id)?.name ?? "")
        .filter((name) => name && name !== full),
    ),
  ].join(" / ");
  return {
    short: [short, series].filter(Boolean).join(" · "),
    full: [full, series].filter(Boolean).join(" · "),
    performers: shown,
    more,
    series,
  };
}
