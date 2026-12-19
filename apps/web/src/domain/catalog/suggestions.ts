import type { CatalogIndex } from "./index.ts";
import type { SearchFieldName, SearchToken } from "./query.ts";
import { formatSearchFilter } from "./query.ts";
import { artistNameKey, exactName, foldArtist, foldPhrase } from "./text.ts";
import { uploaderNames } from "./snapshot.ts";

interface Choice {
  label: string;
  detail: string;
  value: string;
  keys: readonly string[];
}

const fields = [
  { field: "up", title: "UP 主" },
  { field: "cat", title: "分类" },
  { field: "artist", title: "演唱者" },
] as const;

type Choices = Record<SearchFieldName, Choice[]>;

/** 候选随曲库快照更新。同名 UP 主的两个选项分别绑定各自的 mid。 */
export function catalogChoices(index: CatalogIndex): Choices {
  const choices: Choices = { up: [], cat: [], artist: [] };
  const names = uploaderNames(index.snapshot);
  for (const { uploaderMid } of index.snapshot.videos)
    if (uploaderMid != null && !names.has(uploaderMid))
      names.set(uploaderMid, "");
  const counts = new Map<string, number>();
  for (const name of names.values()) {
    const key = exactName(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [mid, name] of names) {
    const key = exactName(name);
    const duplicate = (counts.get(key) ?? 0) > 1;
    const id = String(mid);
    choices.up.push({
      label: name.trim() || "UID " + id,
      detail: key && duplicate ? "mid " + id : "",
      value: !key || duplicate || /^\d+$/u.test(key) ? id : name,
      keys: [foldPhrase(name), id],
    });
  }
  for (const category of index.snapshot.categories) {
    choices.cat.push({
      label: category.name,
      value: category.name,
      detail: category.parentId
        ? (index.categories.get(category.parentId)?.name ?? "")
        : "",
      keys: [category.name, ...category.aliases].map(foldPhrase),
    });
  }
  const artists = new Set<string>();
  const addArtistChoice = (raw: string) => {
    const name = raw.trim();
    const key = artistNameKey(name);
    if (!key || artists.has(key)) return;
    artists.add(key);
    choices.artist.push({
      label: name,
      detail: "",
      value: name,
      keys: [foldArtist(name)],
    });
  };
  const usedArtistKeys = new Set<string>();
  for (const song of index.snapshot.songs) {
    for (const credit of song.artists) {
      addArtistChoice(credit);
      const key = artistNameKey(credit);
      if (key) usedArtistKeys.add(key);
    }
  }
  for (const key of usedArtistKeys) {
    for (const alias of index.artistAliases.get(key) ?? [])
      addArtistChoice(alias);
  }
  return choices;
}

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

// 折叠后长度可能不同（如半角浊音），高亮仍须落在原字的边界。
function highlight(
  label: string,
  needle: string,
  ignoreSpace = false,
): [string, string, string] {
  const fold = ignoreSpace ? foldArtist : foldPhrase;
  const at = fold(label).indexOf(needle);
  if (at < 0) return [label, "", ""];
  let from = 0,
    to = 0,
    offset = 0;
  for (const { segment, index } of graphemes.segment(label)) {
    const piece = fold(segment);
    const next = offset + piece.length;
    if (next <= at) from = index + segment.length;
    if (piece && offset < at + needle.length) to = index + segment.length;
    offset = next;
  }
  return [label.slice(0, from), label.slice(from, to), label.slice(to)];
}

export interface SearchSuggestion {
  syntax: string;
  label: [string, string, string];
  detail: string;
}

/** 先列完全相等的名字，再列开头或中间命中的。带前缀时只查对应的一组。 */
export function suggestSearch(choices: Choices, token: SearchToken) {
  const phraseNeedle = foldPhrase(token.value).trim();
  if (!phraseNeedle) return [];
  const artistNeedle = foldArtist(token.value);
  return fields.flatMap(({ field, title }) => {
    if (token.field && field !== token.field) return [];
    const ignoreSpace = field === "artist";
    const needle = ignoreSpace ? artistNeedle : phraseNeedle;
    if (!needle) return [];
    const matches = choices[field].flatMap((choice) => {
      const rank = Math.min(
        ...choice.keys.map((key) =>
          key === needle
            ? 0
            : key.startsWith(needle)
              ? 1
              : key.includes(needle)
                ? 2
                : Infinity,
        ),
      );
      return Number.isFinite(rank) ? [{ choice, rank }] : [];
    });
    const items: SearchSuggestion[] = matches
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 3)
      .map(({ choice }) => ({
        syntax: formatSearchFilter(field, choice.value, token.excluded),
        label: highlight(choice.label, needle, ignoreSpace),
        detail: choice.detail,
      }));
    return items.length ? [{ field, title, items }] : [];
  });
}
