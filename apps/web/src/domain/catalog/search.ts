import type {
  CatalogIndex,
  ResourceSearchText,
  SongSearchText,
} from "./index.ts";
import type { Resource, Song } from "./model.ts";
import {
  artistNameKey,
  compactText,
  exactName,
  foldPhrase,
  foldText,
} from "./text.ts";
import { parseSearchQuery } from "./query.ts";
import { groupFilterSelections, unavailableFacet } from "./facets.ts";
import type { FilterCounts } from "./facets.ts";
import { resourceUnavailable } from "./resources.ts";

export interface CatalogResult {
  readonly song: Song;
  readonly resources: readonly Resource[];
}

interface TextTerm {
  mode: "word" | "phrase";
  value: string;
}

// 层级越小越靠前。歌曲和资源的关键词同级。
function songTier(text: SongSearchText | undefined, { mode, value }: TextTerm) {
  if (text?.title[mode].includes(value) || text?.aliases[mode].includes(value))
    return 0;
  if (text?.artists[mode].includes(value)) return 1;
  if (text?.categoriesAndKeywords[mode].includes(value)) return 2;
  return Infinity;
}

function resourceTier(
  text: ResourceSearchText | undefined,
  { mode, value }: TextTerm,
) {
  if (text?.keywords[mode].includes(value)) return 2;
  if (text?.titles[mode].includes(value)) return 3;
  if (text?.uploaderAndTags[mode].includes(value)) return 4;
  return Infinity;
}

/** 分类和演唱者约束歌曲，UP 主约束每个资源。普通词和引号短语参与相关度排序。 */
function compileQuery(index: CatalogIndex, query: string) {
  const terms: TextTerm[] = [];
  const songs: ((song: Song) => boolean)[] = [];
  const uploaders: ((mid: number | null) => boolean)[] = [];
  let needsUploader = false;
  for (const { field, value, quoted, excluded } of parseSearchQuery(query)) {
    if (!value.trim()) continue;
    if (field === "cat") {
      const id = index.categoryByName.get(exactName(value));
      songs.push(
        (song) =>
          (id !== undefined && song.categoryIds.includes(id)) !== excluded,
      );
    } else if (field === "artist") {
      const artist = artistNameKey(value);
      if (!artist) continue;
      songs.push(
        (song) =>
          (index.songText.get(song.id)?.artistKeys.has(artist) ?? false) !==
          excluded,
      );
    } else if (field === "up") {
      needsUploader ||= !excluded;
      const name = exactName(value);
      if (/^\d+$/u.test(name)) {
        const id = Number(name);
        uploaders.push((mid) => (mid === id) !== excluded);
      } else {
        uploaders.push(
          (mid) =>
            (mid !== null && index.uploaderByMid.get(mid) === name) !==
            excluded,
        );
      }
    } else {
      const text = quoted ? foldPhrase(value) : foldText(value);
      if (text) terms.push({ mode: quoted ? "phrase" : "word", value: text });
    }
  }
  return { terms, songs, uploaders, needsUploader };
}

function rankTitle(
  title: string,
  terms: readonly string[],
  phrase: string,
): readonly number[] {
  const positions = terms.map((term) => title.indexOf(term));
  if (positions.some((position) => position < 0))
    return [4, 0, 0, title.length];
  const position = title.indexOf(phrase);
  const start = Math.min(...positions);
  const end = Math.max(...positions.map((p, i) => p + (terms[i]?.length ?? 0)));
  return [
    title === phrase ? 0 : title.startsWith(phrase) ? 1 : position >= 0 ? 2 : 3,
    position >= 0 ? position : end - start,
    start,
    title.length,
  ];
}

const none: ReadonlySet<string> = new Set();

/**
 * 按关键词与筛选项筛选歌曲及其资源
 * - 同一筛选组内任选其一，不同组之间都要满足（见 facets.ts 的 selectionKey）
 * - 分类和「无可用资源」看歌曲，人声、审核状态、链接状态、UP 主看资源；不认识的筛选项忽略
 * - 排除的筛选项：带任意一项的歌、资源都去掉；资源因此一个不剩的歌不列出，本来就没有资源的歌不受影响
 * - 歌曲自身可以命中全部词时列出所有符合筛选的资源，否则同一个版本必须补齐余下的词
 * - 没有搜索词时按曲名排；有搜索词时每个词取结果中最靠前的命中层级，加总后再比曲名
 */
export function searchCatalog(
  index: CatalogIndex,
  query: string,
  selected: readonly string[],
  excluded: readonly string[] = [],
): CatalogResult[] {
  const { terms, songs, uploaders, needsUploader } = compileQuery(index, query);
  const titleTerms = terms
    .map((term) => compactText(term.value))
    .filter(Boolean);
  const phrase = titleTerms.join("");
  const required = [...groupFilterSelections(index.facets, selected).values()];
  const results: CatalogResult[] = [];
  const ranked: { result: CatalogResult; rank: readonly number[] }[] = [];

  for (const song of terms.length ? index.snapshot.songs : index.songsByTitle) {
    if (!songs.every((matches) => matches(song))) continue;
    const text = index.songText.get(song.id);
    const resourceTerms: TextTerm[] = [];
    let score = 0;
    for (const term of terms) {
      const tier = songTier(text, term);
      if (tier === Infinity) resourceTerms.push(term);
      else score += tier;
    }
    const own = index.songFacets.get(song.id) ?? none;
    if (excluded.some((id) => own.has(id))) continue;
    const missing = required.filter(
      (group) =>
        !group.some(({ id, scope }) => scope === "song" && own.has(id)),
    );
    let resources = index.resourcesBySong.get(song.id) ?? [];
    if (uploaders.length) {
      const hadResources = resources.length > 0;
      resources = resources.filter((resource) =>
        uploaders.every((matches) => matches(resource.uploaderMid)),
      );
      if (!resources.length && (needsUploader || hadResources)) continue;
    }
    if (missing.length) {
      resources = resources.filter((resource) => {
        const facets = index.resourceFacets.get(resource.id) ?? none;
        return missing.every((group) =>
          group.some(({ id, scope }) => scope === "resource" && facets.has(id)),
        );
      });
    }
    if (excluded.length && resources.length) {
      resources = resources.filter((resource) => {
        const facets = index.resourceFacets.get(resource.id) ?? none;
        return !excluded.some((id) => facets.has(id));
      });
      if (!resources.length) continue;
    }
    if (resourceTerms.length) {
      const best = resourceTerms.map(() => Infinity);
      resources = resources.filter((resource) => {
        const resourceText = index.resourceText.get(resource.id);
        const tiers = resourceTerms.map((term) =>
          resourceTier(resourceText, term),
        );
        if (tiers.includes(Infinity)) return false;
        // 只有能完整命中的版本才参与这首歌的排序。
        for (const [i, tier] of tiers.entries())
          best[i] = Math.min(best[i]!, tier);
        return true;
      });
      for (const tier of best) score += tier;
    }
    if (!resources.length && (resourceTerms.length || missing.length)) continue;
    const result = { song, resources };
    if (!terms.length) results.push(result);
    else {
      const title = text?.title.word ?? foldText(song.title);
      ranked.push({
        result,
        rank: [
          score,
          ...(titleTerms.length ? rankTitle(title, titleTerms, phrase) : []),
        ],
      });
    }
  }

  if (!terms.length) return results;
  return ranked
    .sort((a, b) => {
      for (let i = 0; i < a.rank.length; i++) {
        const difference = (a.rank[i] ?? 0) - (b.rank[i] ?? 0);
        if (difference) return difference;
      }
      return 0;
    })
    .map((entry) => entry.result);
}

/**
 * 每个筛选项在结果里的数字：曲目数（歌曲本身或它列出的任一资源带这一项）
 * 与资源数（「已失效」数失效资源，其余项数可用资源）
 */
export function countFacets(
  index: CatalogIndex,
  results: readonly CatalogResult[],
): FilterCounts {
  const songs = new Map<string, number>(),
    resources = new Map<string, number>();
  function increment(target: Map<string, number>, ids: Iterable<string>) {
    for (const id of ids) target.set(id, (target.get(id) ?? 0) + 1);
  }
  for (const { song, resources: rows } of results) {
    const inherited = index.songFacets.get(song.id) ?? none;
    const songIds = new Set(inherited);
    for (const resource of rows) {
      const own = index.resourceFacets.get(resource.id) ?? none;
      for (const id of own) songIds.add(id);
      increment(
        resources,
        resourceUnavailable(resource)
          ? [unavailableFacet]
          : new Set([...inherited, ...own]),
      );
    }
    increment(songs, songIds);
  }
  return { songs, resources };
}
