const KARAOKE_KEYWORDS = [
  "ニコカラ",
  "纯k",
  "KTV",
  "投屏",
  "卡拉OK",
  "カラオケ",
  "ビリカラ",
];
const normalize = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    // 比较时把长音和波浪号看成同一种分隔：～ 经 NFKC 已经是 ~，ｰ 经 NFKC 已经是 ー。
    // compact 会把它们一起去掉，boundaryText 里都按 ~ 处理，歌名和标题两边一致。
    .replace(/[〜ー]/gu, "~");

export const compact = (value: unknown) =>
  normalize(value).replace(/[\p{P}\p{S}\s_]+/gu, "");
// 标题里的 Lin-K 是制作软件名，不先去掉就会和歌名《Link》一样。
const compactTitle = (title: unknown) =>
  compact(normalize(title).replace(/\blin-k\b/gu, " "));
// 保留长音的歌名长度，只用于去掉长音后长度并列时的先后。
const originalLength = (value: unknown) =>
  [
    ...String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\p{P}\p{S}\s_]+/gu, ""),
  ].length;
// 假名笔误比较要保留长音：ー 与 ウ/オ 之间算一个假名的差别。
const compactLong = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[〜～~]/gu, "ー")
    .replace(/[\p{P}\p{S}\s_]+/gu, "");

const boundaryText = (value: unknown) =>
  normalize(value)
    .replace(/[‐‑‒–—―−－]/gu, "-")
    .replace(/[⧸⁄∕]/gu, "/")
    .replace(/[〜～]/gu, "~")
    .replace(/[･·]/gu, "・")
    .replace(/[’‘`]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/\s+/gu, " ")
    .replace(/\s*([()~・:])\s*/gu, "$1")
    .trim();
const escapePattern = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const BRACKET_CHARACTERS = "()[]{}【】「」『』《》〈〉〔〕〖〗〘〙〚〛";
const isBracket = (character: string | undefined) =>
  Boolean(character) && BRACKET_CHARACTERS.includes(character!);
function prepareBoundary(songName: unknown, allowKanaTypo = false) {
  let song = boundaryText(songName);
  const quotePairs = new Map([
    ["“", "”"],
    ['"', '"'],
    ["「", "」"],
    ["『", "』"],
  ]);
  while (song.length > 2 && quotePairs.get(song[0]) === song.at(-1))
    song = song.slice(1, -1).trim();
  if (!song) return null;
  // Preserve letters/numbers and version suffixes. Only equivalent spelling
  // separators are flexible; repeated ! marks remain significant.
  let pattern = "";
  for (let i = 0; i < song.length; i++) {
    const ch = song[i];
    if (
      i > 0 &&
      ((/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
        song[i - 1],
      ) &&
        /[a-z0-9]/u.test(ch)) ||
        (/[a-z0-9]/u.test(song[i - 1]) &&
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)))
    )
      pattern += "[\\s]*";
    if (allowKanaTypo && /[ぁ-ゖァ-ヺー]/u.test(ch))
      pattern += "[ぁ-ゖァ-ヺー~]";
    else if (/[\s_]/u.test(ch)) pattern += "[\\s_]*";
    else if (ch === '"' || ch === "'") pattern += `["']?`;
    else if (ch === "×") pattern += "[×x]";
    else if (ch === ":" || ch === "・") pattern += "[:_・]?";
    else if (
      (ch === "!" || ch === "?" || ch === "." || ch === "~") &&
      i === song.length - 1 &&
      song[i - 1] !== ch
    )
      pattern += `${escapePattern(ch)}?`;
    else pattern += escapePattern(ch);
  }
  return {
    song,
    expected: [...compact(song)],
    typoExpected: [...compactLong(song)],
    pattern: new RegExp(pattern, "gu"),
    allowKanaTypo,
  };
}

function completeNameBoundary(
  text: string,
  rule: ReturnType<typeof prepareBoundary>,
) {
  if (!rule) return false;
  const { song, expected, typoExpected, pattern, allowKanaTypo } = rule;
  // Locate the complete name first: punctuation belonging to it is never split.
  for (const occurrence of text.matchAll(pattern)) {
    if (allowKanaTypo) {
      const actual = [...compactLong(occurrence[0])];
      if (actual.length !== typoExpected.length) continue;
      const wrong = typoExpected
        .map((ch, index) => [ch, actual[index]])
        .filter(([a, b]) => a !== b);
      if (
        wrong.length !== 1 ||
        !wrong.every(
          ([a, b]) => /[ぁ-ゖァ-ヺー]/u.test(a) && /[ぁ-ゖァ-ヺー]/u.test(b),
        )
      )
        continue;
    }
    const start = occurrence.index!;
    let before = text.slice(0, start).trim();
    const remainder = text.slice(start + occurrence[0].length);
    const after = remainder.trim();
    // Square metadata blocks do not determine the song's spelling.
    before = before
      .replace(/^(?:\s*(?:[【[][^】\]]*[】\]]|《[^》]*》))+\s*/u, "")
      .trim();
    before = before
      .replace(
        /^(?:[「『"](?:ニコカラ|カラオケ|[^"」』]*ktv[^"」』]*)[」』"]|\((?:on|off)(?: vocal)?\))\s*/u,
        "",
      )
      .trim();
    before = before.replace(/^\d+(?:st|nd|rd|th)?\s*单(?:曲)?\s*/u, "").trim();
    const quoted =
      (/[「『“"]$/u.test(before) && /^[」』”"]/u.test(after)) ||
      (/^[【[]$/u.test(before) && /^[】\]]/u.test(after));
    const short = expected.length <= 2;
    const prefix =
      !before ||
      isBracket(before.at(-1)) ||
      /[-|]$/u.test(before) ||
      /\s\/\s*$/u.test(text.slice(0, start));
    // A hyphen immediately followed by a digit is not an artist separator (r-906).
    const description =
      /^(?:full[ ._-]*(?:ver(?:sion)?|版)|(?:covered?\s+)?by\b|cover\b|anime\b|live(?:\b|版)|on[ _-]*vocal\b|off[ _-]*vocal\b|vocal\b|ins\b|日语字幕|卡拉ok|ktv字幕|完整版|修车曲|应援|动画|武道馆)/u.test(
        after,
      );
    const projectSuffix =
      /^(?:bang[ _]*dream!?|(?:tv)?动画第[一二三四五六七八九十\d]+季(?:插曲|主题曲|片头曲|片尾曲))(?:\s*\(\s*(?:on|off)[ _-]*vocal\s*(?:[&/]\s*(?:on|off)[ _-]*vocal)?\s*\))?$/u.test(
        after,
      );
    const suffix =
      !after ||
      isBracket(after[0]) ||
      /[-/|]$/u.test(song) ||
      /^[【[(「『"]/u.test(after) ||
      /^[!?]+(?:$|\s*[【[(「『"])/u.test(after) ||
      /^[/|]/u.test(after) ||
      /^-(?!\d)/u.test(after) ||
      /^_?\s*(?:on|off)[ _-]*vocal\b/u.test(after) ||
      (!short && /^\s/u.test(remainder) && (description || projectSuffix));
    if (
      (quoted || (prefix && suffix)) &&
      !(
        short &&
        /^[-.・]/u.test(after) &&
        /^-(?:\d|[a-z](?:[.・-]|$))/u.test(after)
      )
    )
      return true;
  }
  return false;
}

function permitsKanaTypo(song: string) {
  return [...song].length >= 6 && /[ぁ-ゖァ-ヺー]/u.test(song);
}

export interface SongNameMatch {
  readonly name: string;
  readonly length: number;
  readonly originalLength: number;
  readonly quality: "complete" | "partial" | "kanaTypo";
}

/** 长歌名先做包含判断，实际命中后才需要检查完整边界。 */
export function prepareSongName(name: string) {
  const key = compact(name);
  let boundary: ReturnType<typeof prepareBoundary> | undefined;
  return {
    name,
    key,
    length: [...key].length,
    originalLength: originalLength(name),
    get boundary() {
      if (boundary === undefined) boundary = prepareBoundary(name);
      return boundary;
    },
    typo: permitsKanaTypo(key) ? prepareBoundary(name, true) : null,
  };
}

/** 为一条资源标题准备匹配函数，供整份曲名和别名列表复用。 */
export function songTitleMatcher(title: string) {
  const key = compactTitle(title);
  const text = boundaryText(title);
  return (rule: ReturnType<typeof prepareSongName>): SongNameMatch | null => {
    const { name, length, originalLength } = rule;
    if (!length) return null;
    if (length <= 2 || key.includes(rule.key)) {
      if (completeNameBoundary(text, rule.boundary))
        return { name, length, originalLength, quality: "complete" };
      if (length > 2)
        return { name, length, originalLength, quality: "partial" };
    }
    return completeNameBoundary(text, rule.typo)
      ? { name, length, originalLength, quality: "kanaTypo" }
      : null;
  };
}

export function matchesSongTitle(
  title: unknown,
  songName: unknown,
  forceBoundary = false,
  performerNames: readonly string[] = [],
  allowKanaTypo = true,
) {
  if (
    performerNames.length &&
    matchesCreditedSongTitle(title, songName, performerNames)
  )
    return true;
  const song = compact(songName);
  if (!song) return false;
  const exact =
    !forceBoundary && [...song].length > 2
      ? compactTitle(title).includes(song)
      : completeNameBoundary(boundaryText(title), prepareBoundary(songName));
  if (exact) return true;
  return (
    allowKanaTypo &&
    permitsKanaTypo(song) &&
    completeNameBoundary(boundaryText(title), prepareBoundary(songName, true))
  );
}

function matchesCreditedSongTitle(
  title: unknown,
  songName: unknown,
  performerNames: readonly string[],
) {
  const text = boundaryText(title),
    song = boundaryText(songName);
  if (!song || [...compact(song)].length <= 2) return false;
  const index = text.indexOf(song);
  if (index < 0) return false;
  const before = text
    .slice(0, index)
    .replace(/(?:【[^】]*】|\[[^\]]*\]|《[^》]*》)/gu, "")
    .replace(/[【】[\]《》「」『』()]/gu, "")
    .trim();
  if (before) return false;
  let after = text.slice(index + song.length);
  if (!/^\s/u.test(after)) return false;
  after = after.trim().replace(/^小组\s*/u, "");
  const performer = performerNames
    .map(boundaryText)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .find((name) => after.startsWith(name));
  if (!performer) return false;
  after = after.slice(performer.length).trim();
  after = after.replace(
    /^(?:[一二三四五六七八九十\d]+单(?:曲)?|第[一二三四五六七八九十\d]+张单曲)\s*/u,
    "",
  );
  return (
    !after ||
    /^\(\s*(?:on|off)\s*vocal\s*(?:[&/]\s*(?:on|off)\s*vocal)?\s*\)$/u.test(
      after,
    )
  );
}

/**
 * 自动挂歌要有独立的曲名和完整署名。一处「日向坂46」不能同时证明歌名《日向坂》，
 * 同名曲《≠ME》则要在署名之外再出现一次。未署名的资源仍留给人工核对。
 */
export function matchesCreditedSong(
  text: string,
  title: string,
  aliases: readonly string[],
  artists: readonly string[],
) {
  const body = compact(text);
  return artists.some((artist) => {
    const credit = compact(artist);
    if (!credit || !body.includes(credit)) return false;
    const name = artist.normalize("NFKC").trim();
    // compact 会丢掉团名前的数学符号，不能用 Come 中的 me 证明 ≠ME。
    const signed = /^\p{Sm}/u.test(name);
    const names = [title, ...aliases];
    if (!signed && !names.some((n) => credit.includes(compact(n))))
      return names.some((n) => matchesSongTitle(text, n, false, artists));

    const pattern = signed
      ? escapePattern(name[0]) +
        String.raw`\s*` +
        escapePattern(name.slice(1).trim()) +
        String.raw`(?![a-z])`
      : [...credit].map(escapePattern).join(String.raw`[\p{P}\p{S}\sー]*`);
    const normalized = text.normalize("NFKC");
    const token = new RegExp(pattern, "iu");
    if (!token.test(normalized)) return false;
    return names.some((n) => {
      if (compact(n) === credit)
        return token.test(normalized.replace(token, " "));
      // 团名在主标题和分 P 重复出现也不能命中只占团名一部分的歌。
      const rest = normalized.replace(new RegExp(pattern, "giu"), " ");
      return matchesSongTitle(rest, n, false, artists);
    });
  });
}

export function matchedKaraokeKeywords(...fields: unknown[]) {
  return KARAOKE_KEYWORDS.filter((keyword) =>
    fields.some((field) => compact(field).includes(compact(keyword))),
  );
}

// This gate only admits a detail request. It never authorizes an association.
export function searchCandidateGate(
  title: string,
  tags: unknown,
  songName: string,
) {
  if (!matchedKaraokeKeywords(title, tags).length) return null;
  if (
    compact(title).includes(compact(songName)) ||
    matchesSongTitle(title, songName, true)
  )
    return "title";
  return /合集|系列|全曲|歌单|歌單|一起来唱|一起來唱|メドレー|まとめ|\b(?:collection|playlist|medley)\b/iu.test(
    title,
  )
    ? "collection"
    : null;
}

export function songSearchVariants(songName: unknown) {
  const original = String(songName).normalize("NFKC").trim();
  const forms = new Set([original, original.replace(/\s+/gu, "")]);
  for (const base of [...forms]) {
    const chars = [...base];
    for (let i = 1; i < chars.length; i++) {
      if (!/[ァ-ヺ]/u.test(chars[i - 1])) continue;
      const replacements =
        chars[i] === "ー"
          ? ["ウ", "オ"]
          : ["ウ", "オ"].includes(chars[i])
            ? ["ー"]
            : [];
      for (const replacement of replacements)
        forms.add(
          chars.slice(0, i).join("") +
            replacement +
            chars.slice(i + 1).join(""),
        );
    }
  }
  return [...forms].filter(Boolean);
}
