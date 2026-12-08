import type { Song, Tag } from "./model.ts";

/**
 * 歌曲卡片副标题：演唱者 · 分类（只列最下层）
 * 演唱者以「、」分隔，超过三位时简写为前三位加「等」
 */
export function songCredits(song: Song, tags: ReadonlyMap<string, Tag>) {
  const performers = song.artist
    .split("、")
    .map((name) => name.trim())
    .filter(Boolean);
  const short =
    performers.slice(0, 3).join("、") + (performers.length > 3 ? "等" : "");
  const linked = song.tagIds.flatMap((id) => {
    const tag = tags.get(id);
    return tag?.kind === "series" ? [tag] : [];
  });
  // 歌曲挂在分类路径的每一层上，只显示最下面的那层（上级不重复显示）
  const parents = new Set(linked.map((tag) => tag.parentId));
  const series = [
    ...new Set(
      linked
        .filter((tag) => !parents.has(tag.id) && tag.name !== song.artist)
        .map((tag) => tag.name),
    ),
  ].join(" / ");
  return {
    short: [short, series].filter(Boolean).join(" · "),
    full: [song.artist, series].filter(Boolean).join(" · "),
  };
}
