import { parentOf } from "./categories.ts";
import type { Category, Song } from "./model.ts";

/**
 * 歌曲卡片副标题：演唱者 · 分类（只列最下层）
 * 演唱者以「、」分隔，超过三位时简写为前三位加「等」
 */
export function songCredits(
  song: Song,
  categories: ReadonlyMap<string, Category>,
) {
  const performers = song.artist
    .split("、")
    .map((name) => name.trim())
    .filter(Boolean);
  const short =
    performers.slice(0, 3).join("、") + (performers.length > 3 ? "等" : "");
  const linked = song.categoryIds.filter((id) => categories.has(id));
  // 歌曲通常挂在分类路径的每一层上，只显示最下面的那层（上级不重复显示）
  const parents = new Set(linked.map((id) => parentOf(id, categories)));
  const series = [
    ...new Set(
      linked
        .filter((id) => !parents.has(id))
        .map((id) => categories.get(id)?.name ?? "")
        .filter((name) => name && name !== song.artist),
    ),
  ].join(" / ");
  return {
    short: [short, series].filter(Boolean).join(" · "),
    full: [song.artist, series].filter(Boolean).join(" · "),
  };
}
