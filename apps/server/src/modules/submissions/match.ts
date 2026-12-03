import { matchesSongTitle } from "@atlas/shared/rules/search-rules";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";

export interface SongIdentity {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly aliases: readonly string[];
}

const compact = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s_]+/gu, "");

/**
 * 分 P 用来匹配和标注的文字：多 P 视频的总标题通常是合集名，只看分 P 标题；
 * 单 P 视频看视频标题加分 P 标题
 */
export function partText(videoTitle: string, partTitle: string, parts: number) {
  if (parts > 1) return partTitle;
  // 单 P 视频的分 P 标题通常就是视频标题本身，重复时只保留一份
  const part = partTitle.trim();
  return part && !videoTitle.includes(part)
    ? videoTitle + " " + part
    : videoTitle;
}

/**
 * 判断一首歌是否同时对上曲名和演唱者
 * - 曲名（或任一别名）按标题规则出现在文字中
 * - 演唱者（以「、」分隔的任一位）出现在文字中；没填演唱者的歌不参与自动匹配
 */
function matches(song: SongIdentity, text: string) {
  const performers = song.artist
    .split("、")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!performers.length) return false;
  const body = compact(text);
  if (!performers.some((name) => body.includes(compact(name)))) return false;
  return [song.title, ...song.aliases].some((name) =>
    matchesSongTitle(text, name, false, performers),
  );
}

/**
 * 自动挂歌：曲名和演唱者都对上、且只对上一首歌时返回那首歌；
 * 其余情况（只有曲名、同名多首、演唱者对不上）返回 null，留给审核
 */
export function matchSong(songs: readonly SongIdentity[], text: string) {
  const found = songs.filter((song) => matches(song, text));
  return found.length === 1 ? found[0]! : null;
}

/**
 * 只有曲名对上的歌（不看演唱者），供收录后询问「要不要挂到这首」
 * @returns 最多 5 首
 */
export function titleCandidates(songs: readonly SongIdentity[], text: string) {
  return songs
    .filter((song) =>
      [song.title, ...song.aliases].some((name) =>
        matchesSongTitle(text, name),
      ),
    )
    .slice(0, 5);
}

const livePattern = /(?:^|[^a-z])live(?:$|[^a-z])|ライブ|现场|現場/;

/**
 * 按标题标注人声与 LIVE；判断不了人声时标「未标注Vocal」
 * @param videoTitle 视频标题
 * @param partTitle 分 P 标题
 * @param songNames 已匹配歌曲的名字，避免歌名里的词被当成人声标记
 */
export function autoTags(
  videoTitle: string,
  partTitle: string,
  songNames: readonly string[] = [],
) {
  const vocal = inferVideoTags(videoTitle, partTitle, "", songNames);
  const tags = vocal.length ? [...vocal] : ["vocal-unmarked"];
  const text = (partTitle || videoTitle).normalize("NFKC").toLowerCase();
  if (livePattern.test(text)) tags.push("live");
  return tags;
}
