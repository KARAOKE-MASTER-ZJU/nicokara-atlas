import type { Song, Tag } from "./model.ts";

/**
 * 歌曲卡片副标题：演唱者 · 系列
 * 演唱者以「、」分隔，超过三位时简写为前三位加「等」
 */
export function songCredits(song: Song, tags: ReadonlyMap<string, Tag>) {
  const performers = song.artist
    .split("、")
    .map((name) => name.trim())
    .filter(Boolean);
  const short =
    performers.slice(0, 3).join("、") + (performers.length > 3 ? "等" : "");
  const series = [
    ...new Set(
      song.tagIds.flatMap((id) => {
        const tag = tags.get(id);
        return tag?.kind === "series" && tag.name !== song.artist
          ? [tag.name]
          : [];
      }),
    ),
  ].join(" / ");
  return {
    short: [short, series].filter(Boolean).join(" · "),
    full: [song.artist, series].filter(Boolean).join(" · "),
  };
}
