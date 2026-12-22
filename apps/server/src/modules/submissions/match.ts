import { compact, matchesSongTitle } from "@atlas/shared/rules/search-rules";

export interface SongIdentity {
  readonly id: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly aliases: readonly string[];
}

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

// compact 会丢掉团名里的符号，不能凭英文里的 me / love / joy 认出演唱者。
const symbolGroups = new Map([
  ["=love", /=\s*love(?![a-z])/iu],
  ["≠me", /≠\s*me(?![a-z])/iu],
  ["≒joy", /≒\s*joy(?![a-z])/iu],
]);

/**
 * 判断一首歌是否同时对上曲名和演唱者
 * - 曲名（或任一别名）按标题规则出现在文字中
 * - 任一项完整的演唱署名出现在文字中；没填演唱者的歌不参与自动匹配
 */
function matches(song: SongIdentity, text: string) {
  const performers = song.artists;
  const body = compact(text);
  const hasTitle = (value: string) =>
    [song.title, ...song.aliases].some((title) =>
      matchesSongTitle(value, title, false, performers),
    );
  return performers.some((name) => {
    const group = symbolGroups.get(name.normalize("NFKC").toLowerCase());
    if (group) {
      const normalized = text.normalize("NFKC");
      if (!group.test(normalized)) return false;
      // 三团都有同名曲，不能让一处团名同时充当歌名和署名。
      const rest = normalized.replace(group, " ");
      if (
        song.title.normalize("NFKC").toLowerCase() ===
        name.normalize("NFKC").toLowerCase()
      )
        return group.test(rest);
      return hasTitle(rest);
    }
    // 「日向坂46」里的团名不是歌曲《日向坂》。只在独立的曲名部分找这首歌。
    const credit = compact(name);
    if (credit === "日向坂46" && compact(song.title) === "日向坂") {
      const normalized = text.normalize("NFKC");
      const rest = normalized.replace(/日向坂\s*46/gu, " ");
      return normalized !== rest && hasTitle(rest);
    }
    return credit.length > 0 && body.includes(credit) && hasTitle(text);
  });
}

/**
 * 自动挂歌：曲名和演唱者都对上、且只对上一首歌时返回那首歌；
 * 其余情况（只有曲名、同名多首、演唱者对不上）返回 null，留给审核
 */
export function matchSong(songs: readonly SongIdentity[], text: string) {
  const found = songs.filter((song) => matches(song, text));
  return found.length === 1 ? found[0]! : null;
}

/** 候选按目标、推荐、其余同名歌曲排列；同一首歌只出现一次。 */
export function suggestSongs(
  candidates: readonly SongIdentity[],
  suggested: SongIdentity | null,
  target: SongIdentity | null | undefined,
) {
  const ordered = new Set([target, suggested, ...candidates]);
  return {
    suggestedSongId: suggested?.id ?? null,
    candidates: [...ordered]
      .flatMap((song) =>
        song ? [{ id: song.id, title: song.title, artists: song.artists }] : [],
      )
      .slice(0, 5),
  };
}
