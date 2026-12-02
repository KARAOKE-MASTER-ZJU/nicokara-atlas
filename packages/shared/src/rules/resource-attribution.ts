export interface TrackIdentity {
  readonly id: string;
  readonly title: string;
  readonly aliases?: readonly string[];
}
export interface VersionIdentity {
  readonly id?: string;
  readonly trackId: string;
  readonly displayName: string;
}
export interface ResourcePart {
  page: number;
  part?: string;
  duration?: number | string;
}
export interface VideoTag {
  tag_name?: string;
  name?: string;
}
export interface SourceVideo {
  bvid: string;
  title: string;
  parts?: ResourcePart[];
  tags?: unknown;
  tag?: unknown;
  videoTags?: unknown;
  description?: string;
  desc?: string;
  metadataComplete?: boolean;
  performerNames?: readonly string[];
}
export interface Attribution {
  part: ResourcePart;
  trackId: string | null;
  versionId: string | null;
  candidateIds: string[];
  status: "matched" | "review" | "unmatched";
  reason: string;
}
type Catalog = ReturnType<typeof catalogFor>;
type SongField = {
  matches: TrackIdentity[];
  structured: boolean;
  field: string;
  rule?: string;
  extracted?: boolean;
  ambiguous?: boolean;
};

import { matchesSongTitle, matchedKaraokeKeywords } from "./search-rules.js";

const canonical = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .replace(/[‐‑‒–—―−－]/gu, "-")
    .replace(/[’‘`]/gu, "'")
    .replace(/[“”]/gu, '"')
    .trim();
const keyOf = (value: unknown) =>
  canonical(value)
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s_]+/gu, "");

// Build once per video; tracks/aliases can be edited in place in the browser.
function catalogFor(
  tracks: readonly TrackIdentity[],
  versions: readonly VersionIdentity[],
) {
  const byTrack = new Map<string, VersionIdentity[]>();
  for (const version of versions) {
    if (!byTrack.has(version.trackId)) byTrack.set(version.trackId, []);
    byTrack.get(version.trackId)!.push(version);
  }
  const names = tracks
    .filter((t) => t.id !== "unclassified-resources" && t.title !== "未归类")
    .flatMap((track) =>
      [track.title, ...(track.aliases || [])]
        .filter(Boolean)
        .map((name) => ({ track, name, key: keyOf(name) })),
    );
  const artists = new Set(
    versions
      .flatMap((v) => String(v.displayName || "").split(/[、，,]/u))
      .map(keyOf)
      .filter(Boolean),
  );
  const artistNames = [
    ...new Set(
      versions
        .flatMap((v) => String(v.displayName || "").split(/[、，,]/u))
        .map(canonical)
        .filter((name) => keyOf(name).length >= 2 && name !== "待确认演唱者"),
    ),
  ];
  return { byTrack, names, artists, artistNames };
}

export function cleanResourceCaption(value: unknown) {
  return canonical(value)
    .replace(/(?:_\d+)?_(?:\d*nicokaraoutput|yurika出力)[\w_]*$/iu, "")
    .replace(
      /_(?:x26[45]|h26[45]|(?:[a-z]{2}_)?lyrics|ニコカラメーカー\d*出力|bilibili|\d+out)(?:\s*\(\d+\))?$/iu,
      "",
    )
    .replace(/[-_]k(?:[-_](?:on|off))?(?:[_-]\d+)?$/iu, "")
    .replace(/^(.{1,12})\d{8,}[_-]\d+$/u, "$1")
    .trim();
}

export function resourceFormatLabel(value: unknown) {
  if (/^(?:one\s*p|[a-z]+\s+mix)\.?\s*ver\.?$/iu.test(canonical(value)))
    return true;
  const label = canonical(value)
    .toLowerCase()
    .replace(/[【】[\]()「」『』＜＞<>]/gu, " ")
    .replace(
      /(?:[+\-±]\s*\d+\s*(?:key|キー)?|(?:key|キー)\s*[+\-±]?\d+)/giu,
      " pitch ",
    )
    .replace(/\d+(?:mix|d)|master\d*|mdx\d+[a-z]?/giu, " mix ")
    .replace(/[+&/_|.\-\s]+/gu, " ")
    .trim();
  const token =
    "(?:on|off|vocal|vocla|voice|v|with|without|no|only|backing|vocals|chorus|コーラスあり|コーラスなし|男性キー|女性キー|リン抜き|キー|pitch|mix|mixed|full|short|tv|size|ver|version|live|cd|mv|amv|pv|pcs|original|karaoke|instrumental|ins|inst|visualizer|ハモリ|ニコカラ|プロセカ|sekai|原唱|原声|伴奏|和声|人声|字幕|假名|假音|注音|罗马音|罗马字|音源|音频|原曲|合|分|有|无|带|保留|部分|纯|旧版|彩蛋版|原key|降调版|分轨降调|男调|女调|ai消音|静态图片|静态封面版|官方mv版|官方动态歌词版|动画伴奏|自用|仅封面|封面|纯享版|无字幕纯享版|替换原曲|音乐替换|字幕简化|补全漏音|hi[ ]?res源|并排对比|原版|歌姬计划|版|\\d+(?:st|nd|rd|th)?|p\\d+)";
  return !!label && new RegExp(`^(?:${token}\\s*)+$`, "u").test(label);
}

// Only explicit technical spans are removed; punctuation inside a song stays.
function withoutTechnicalMetadata(value: unknown) {
  return canonical(value)
    .replace(/\bhi[- ]?res\s+\d{2,3}\s*\/\s*(?:16|24|32)\b/giu, " ")
    .trim();
}

function performanceSuffix(value: unknown) {
  return /^(?:ML\d+(?:st|nd|rd|th)?\s+DAY[12]|(?:亚巡\s*)?live现场)(?:\s*\([^)]*\))?$/iu.test(
    canonical(value),
  );
}

function knownArtistSuffix(value: string, catalog: Catalog): boolean {
  const text = canonical(value).toLowerCase();
  return catalog.artistNames.some((name) => {
    const artist = canonical(name).toLowerCase();
    if (!text.startsWith(artist)) return false;
    const tail = text.slice(artist.length).trim();
    if (/^[/、×]/u.test(tail))
      return knownArtistSuffix(tail.slice(1).trim(), catalog);
    return !tail || resourceFormatLabel(tail) || performanceSuffix(tail);
  });
}

function cleanSongField(value: string, catalog: Catalog) {
  let text = withoutTechnicalMetadata(value);
  // A catalogue title may itself end in "(Live)" or "(MyGO!!!!! ver.)".
  if (
    catalog.names.some(
      (n) => canonical(n.name).toLowerCase() === text.toLowerCase(),
    )
  )
    return text;
  while (true) {
    const suffix = text.match(/\s*\(([^()]*)\)\s*$/u);
    if (!suffix || !resourceFormatLabel(suffix[1])) break;
    text = text.slice(0, suffix.index).trim();
  }
  return text.replace(/(?:\s+|[-_])(?:on|off)[ _-]*vocal[-_ ]*$/iu, "").trim();
}

function nameMatches(value: unknown, catalog: Catalog) {
  const text = withoutTechnicalMetadata(cleanResourceCaption(value)),
    key = keyOf(text);
  const found = catalog.names.filter(
    (entry) =>
      entry.key &&
      key.includes(entry.key) &&
      (matchesSongTitle(
        text,
        entry.name,
        true,
        catalog.byTrack.get(entry.track.id)?.map((v) => v.displayName) || [],
        false,
      ) ||
        (/-/u.test(entry.name) &&
          matchesSongTitle(
            text.replace(/\s*-\s*/gu, "-"),
            canonical(entry.name).replace(/\s*-\s*/gu, "-"),
            true,
            [],
            false,
          )) ||
        (canonical(text)
          .toLowerCase()
          .startsWith(canonical(entry.name).toLowerCase()) &&
          (resourceFormatLabel(text.slice(canonical(entry.name).length)) ||
            knownArtistSuffix(
              text.slice(canonical(entry.name).length),
              catalog,
            ) ||
            performanceSuffix(text.slice(canonical(entry.name).length))))),
  );
  if (!found.length) return [];
  const first = Math.min(...found.map((entry) => key.indexOf(entry.key)));
  const leading = found.filter((entry) => key.indexOf(entry.key) === first);
  const longest = Math.max(...leading.map((entry) => entry.key.length));
  return [
    ...new Map(
      leading
        .filter((entry) => entry.key.length === longest)
        .map((entry) => [entry.track.id, entry.track]),
    ).values(),
  ];
}

function songField(value: unknown, catalog: Catalog): SongField {
  let text = cleanResourceCaption(value).replace(
    /^(?:自用|卡拉OK字幕|纯K\/(?:on|off) vocal)\s*/iu,
    "",
  );
  const result = (
    field: string,
    structured = false,
    rule = "catalog-boundary",
    extracted = false,
  ) => {
    field = cleanSongField(field, catalog);
    const matches = nameMatches(field, catalog);
    return {
      matches,
      structured,
      field,
      rule,
      extracted: extracted || matches.length > 0,
    };
  };
  const exact = catalog.names.filter(
    (n) =>
      n.key === keyOf(text) && matchesSongTitle(text, n.name, true, [], false),
  );
  if (exact.length) return result(text);
  if (resourceFormatLabel(text)) return result("", false, "format");
  if (
    /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|\d{4}-\d{2}-\d{2}[ T_]\d{2}[-:]\d{2}[-:]\d{2}(?:_\d+)*|nicovideo[-_].*)$/iu.test(
      text,
    )
  )
    return result("", false, "export-label");
  const artist = (value: string) =>
    catalog.artists.has(keyOf(value.replace(/\([^)]*\)/gu, "")));
  const stripMarker = (value: string) =>
    value.replace(
      /^(?:(?:ニコカラ|カラオケ|ビリカラ|ktv|纯k(?:投屏)?|卡拉ok(?:字幕)?)\s*[/|-]?\s*)+/iu,
      "",
    );
  text = text.replace(/^(?:on|off)[ _-]*(?:vocal|vocla|v)\s*/iu, "");
  while (true) {
    text = stripMarker(text.replace(/^[】\]]+\s*/u, ""));
    const block = text.match(/^[【[「『《"]([^】\]」』》"]+)[】\]」』》"]\s*/u);
    if (!block) break;
    const rest = text.slice(block[0].length);
    // Preserve names such as "UNIONS" Road and franchise/title roles around OP/ED.
    if (
      catalog.names.some(
        (n) =>
          n.key.length > keyOf(block[1]).length &&
          keyOf(text).startsWith(n.key) &&
          matchesSongTitle(text, n.name, true, [], false),
      )
    )
      break;
    if (
      !artist(block[1]) &&
      nameMatches(block[1], catalog).length &&
      !/^(?:op|ed)\d*(?:\s|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/iu.test(
        rest,
      )
    )
      return result(
        block[1],
        !!rest &&
          !resourceFormatLabel(rest) &&
          /^(?:[-/|]|[\p{L}\p{N}])/u.test(rest),
        "quoted-song",
        true,
      );
    if (
      /^[「『《"]/u.test(block[0]) &&
      !artist(block[1]) &&
      !matchedKaraokeKeywords(block[1]).length &&
      (!rest ||
        /^[-/|]|\bhi[- ]?res\s+\d/iu.test(rest) ||
        resourceFormatLabel(rest))
    )
      return result(block[1], true, "quoted-song", true);
    text = rest;
  }
  text = stripMarker(text.replace(/^(?:\([^)]*\)\s*|自用\s*)+/u, ""));
  // Known names containing quotes and following OP/ED metadata must not be
  // replaced by a later quoted franchise, e.g. Singing “OURS” / 怪物『...OP』.
  const leading = nameMatches(text, catalog);
  const prefixName = leading
    .flatMap((t) => [t.title, ...(t.aliases || [])])
    .find(
      (n) =>
        canonical(text).toLowerCase().startsWith(canonical(n).toLowerCase()) &&
        (/["']/u.test(canonical(n)) ||
          /^[【[『「(]/u.test(text.slice(canonical(n).length).trim()) ||
          knownArtistSuffix(text.slice(canonical(n).length), catalog) ||
          performanceSuffix(text.slice(canonical(n).length))),
    );
  if (
    prefixName &&
    !artist(prefixName) &&
    !/^[-/|]/u.test(text.slice(canonical(prefixName).length).trim())
  )
    return result(
      text,
      knownArtistSuffix(text.slice(canonical(prefixName).length), catalog),
      "catalog-prefix",
      true,
    );
  const opening = text.match(
    /^(?:.{0,100}?(?<![a-z])(?:op|ed)\d*|.{0,100}?(?:片头曲|片尾曲|插曲|角色歌))(?:\s*(?:完整版)?\s*[-:|]?\s+|(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]))(.+)$/iu,
  );
  const startsWithSong = leading.some((t) =>
    [t.title, ...(t.aliases || [])].some(
      (n) => !artist(n) && keyOf(text).startsWith(keyOf(n)),
    ),
  );
  if (opening && !startsWithSong && !resourceFormatLabel(opening[1]))
    return result(opening[1], true, "theme-song", true);
  const quoted = text.match(/^(.*?)\s*[「『“"《]([^」』”"》]+)[」』”"》]/u);
  if (
    quoted &&
    (!prefixName || artist(prefixName)) &&
    (artist(quoted[1]) || !nameMatches(quoted[1], catalog).length)
  )
    return result(quoted[2], true, "quoted-song", true);
  text = text.replace(/[【[《『「].*$/u, "").trim();
  // A complete catalogue name (including its hyphens) wins before credit splitting.
  const full = nameMatches(text, catalog);
  if (
    full.some((t) =>
      [t.title, ...(t.aliases || [])].some(
        (n) =>
          keyOf(text) === keyOf(n) ||
          (/[-/]/u.test(canonical(n)) && keyOf(text).startsWith(keyOf(n))),
      ),
    )
  )
    return result(text);
  const split =
    text.match(/^(.+?)\s+(?:[-/|])\s+(.+)$/u) ||
    text.match(/^(.+?)\s*[/|]\s*(.+)$/u) ||
    text.match(/^(.+?)\s*-(?!\d)\s*(.+)$/u);
  if (split) {
    const [left, right] = split.slice(1),
      a = nameMatches(left, catalog),
      b = nameMatches(right, catalog);
    if (resourceFormatLabel(text) && !full.length) return result("");
    if (resourceFormatLabel(right) && a.length) return result(left);
    if (a.length && b.length && artist(left) && artist(right))
      return {
        matches: [...new Map([...a, ...b].map((t) => [t.id, t])).values()],
        structured: true,
        field: text,
        ambiguous: true,
      };
    if (
      artist(left) &&
      !b.length &&
      /^(?:one|two|first|second|final)\b/iu.test(right)
    )
      return result("", false, "export-label");
    if (artist(left) && b.length)
      return result(right, true, "artist-prefix", true);
    if (artist(right) && a.length)
      return result(left, true, "artist-suffix", true);
    // Evaluate both orientations. Two plausible song fields remain ambiguous.
    if (a.length && b.length)
      return {
        matches: [...new Map([...a, ...b].map((t) => [t.id, t])).values()],
        structured: true,
        field: text,
        ambiguous: true,
      };
    if (b.length && !artist(right))
      return result(right, true, "credit-boundary", true);
    if (a.length && !artist(left))
      return result(left, true, "credit-boundary", true);
    return {
      matches: [],
      structured: true,
      field: text,
      rule: "unparsed-credit",
      extracted: false,
    };
  }
  return result(text, false, "plain-title", !!text);
}

// Also used by automatic suggestions, so they cannot search the discarded
// artist/quality text after the attribution parser has isolated a song.
export function extractResourceSongTitle(
  value: unknown,
  tracks: readonly TrackIdentity[] = [],
  versions: readonly VersionIdentity[] = [],
) {
  const parsed = songField(value, catalogFor(tracks, versions));
  const { field, rule, extracted, matches, ambiguous } = parsed;
  return {
    field,
    title: matches.length === 1 ? matches[0].title : extracted ? field : null,
    rule: rule || "ambiguous-credit",
    status: ambiguous
      ? "ambiguous"
      : extracted
        ? "extracted"
        : field
          ? "unparsed"
          : "format",
    candidateIds: matches.map((t) => t.id),
  };
}

function performerMention(context: string, displayName: string) {
  const text = canonical(context).toLowerCase();
  return String(displayName || "")
    .split(/[、，,]/u)
    .some((name) => {
      const normalized = canonical(name).toLowerCase();
      if (keyOf(normalized).length < 2 || normalized === "待确认演唱者")
        return false;
      const escaped = normalized
        .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
        .replace(/\s+/gu, "\\s*");
      // Word boundaries also protect short names, e.g. Ai inside kawaii.
      return new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
        "iu",
      ).test(text);
    });
}

function evidenceWinner<T>(
  entries: readonly T[],
  contexts: readonly string[],
  names: (entry: T) => readonly string[],
): T | null {
  for (const context of contexts) {
    const supported = entries.filter((entry) =>
      names(entry).some((name) => performerMention(context, name)),
    );
    if (supported.length === 1) return supported[0];
    if (supported.length > 1) return null;
  }
  return null;
}

function projectEvidence(track: TrackIdentity, context: string) {
  if (track.id.startsWith("fujiwarahaji:"))
    return /偶像大师|アイドルマスター|アイマス|idol(?:m[@＠]ster|master)|シャニマス|シャイニーカラーズ|ミリオン|シンデレラ|学マス|学園アイドル|765|side[ _-]*m/iu.test(
      context,
    );
  if (track.id.startsWith("llfans:"))
    return /love[ _]*live|lovelive|ラブライブ|aqours|liella|μ's|蓮ノ空|虹ヶ咲|莲之空/iu.test(
      context,
    );
  if (track.id.startsWith("bestdori:"))
    return /bang[ _]*dream|バンドリ|邦邦|roselia|poppin.?party|mygo/iu.test(
      context,
    );
  return true;
}

export function planResourceAttribution(
  tracks: readonly TrackIdentity[],
  item: SourceVideo,
  versions: readonly VersionIdentity[] = [],
): Attribution[] {
  const tags = Array.isArray(item.tags)
    ? (item.tags as (string | VideoTag)[]).map((t) =>
        typeof t === "string" ? t : t.tag_name || t.name || "",
      )
    : String(item.tag || item.videoTags || "").split(/[,，;]/u);
  if (item.metadataComplete === false || !item.parts?.length) return [];
  const catalog = catalogFor(tracks, versions),
    parent = songField(item.title, catalog);
  const auxiliary = [item.description || item.desc || "", ...tags].join(" ");
  const parentSong = parent.ambiguous
    ? null
    : parent.matches.length === 1
      ? parent.matches[0]
      : evidenceWinner(parent.matches, [item.title, auxiliary], (t) =>
          (catalog.byTrack.get(t.id) || []).map((v) => v.displayName),
        );
  const strictParts = item.parts.length >= 20 && !parentSong;
  return item.parts
    .filter(
      (part) => matchedKaraokeKeywords(item.title, part.part, ...tags).length,
    )
    .map((part) => {
      const page = songField(part.part, catalog),
        contexts = [part.part || "", item.title || "", auxiliary];
      const placeholder =
        /正片.*(?:下|后|下一)[pPＰ]|(?:下一|下个|下一个|次の)[pPＰ]|预告|預告|试看|試看/iu.test(
          part.part || "",
        );
      let matches = page.matches,
        reason = "part-title";
      if (placeholder) {
        matches = parent.matches;
        reason = "placeholder";
      } else if (page.ambiguous) reason = "ambiguous-song";
      else if (
        !matches.length &&
        !strictParts &&
        parentSong &&
        !page.structured
      ) {
        matches = [parentSong];
        reason = "main-title";
      } else if (
        !matches.length &&
        page.structured &&
        (!page.extracted || parent.matches.length)
      ) {
        matches = parent.matches;
        reason = "uncertain-part-credit";
      } else if (!matches.length && !strictParts && parent.matches.length) {
        matches = parent.matches;
        reason = "ambiguous-song";
      }
      const selected =
        matches.length === 1
          ? matches[0]
          : evidenceWinner(matches, contexts, (t) =>
              (catalog.byTrack.get(t.id) || []).map((v) => v.displayName),
            );
      const candidateIds = matches.map((t) => t.id);
      const review = (code: string): Attribution => ({
        part,
        trackId: null,
        versionId: null,
        candidateIds,
        status: "review",
        reason: code,
      });
      if (
        parentSong &&
        page.matches.length &&
        !page.matches.some((t) => t.id === parentSong.id)
      ) {
        return {
          ...review("conflicting-song"),
          candidateIds: [...new Set([parentSong.id, ...candidateIds])],
        };
      }
      if (placeholder || page.ambiguous || reason === "uncertain-part-credit")
        return review(reason);
      if (parent.ambiguous && !page.matches.length)
        return review("ambiguous-song");
      if (!selected)
        return {
          part,
          trackId: null,
          versionId: null,
          candidateIds,
          status: matches.length ? "review" : "unmatched",
          reason: matches.length ? "ambiguous-song" : "no-song-name",
        };
      const identityContext = contexts.join(" ");
      const explicitCredit =
        /covered?\s+by|[」”"\]]\s*[\p{L}]|[《『【][^》』】]*(?:op|ed)\d*/iu.test(
          [item.title, part.part].join(" "),
        );
      if (
        (page.structured || parent.structured || explicitCredit) &&
        !projectEvidence(selected, identityContext) &&
        !contexts.some((c) =>
          (catalog.byTrack.get(selected.id) || []).some((v) =>
            performerMention(c, v.displayName),
          ),
        )
      )
        return review("identity-conflict");
      const songVersions = catalog.byTrack.get(selected.id) || [];
      const version =
        songVersions.length === 1
          ? songVersions[0]
          : evidenceWinner(songVersions, contexts, (v) => [v.displayName]);
      if (songVersions.length > 1 && !version)
        return review("ambiguous-version");
      return {
        part,
        trackId: selected.id,
        versionId: version?.id || null,
        candidateIds,
        status: "matched",
        reason,
      };
    });
}
