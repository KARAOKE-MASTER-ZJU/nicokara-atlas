import type {
  CatalogIndex,
  ResourceSearchText,
  SongSearchText,
} from "./index.ts";
import type { Resource, Song } from "./model.ts";
import { foldText, searchTerms } from "./text.ts";
import { groupFilterSelections } from "./facets.ts";
import type { FilterCounts } from "./facets.ts";
import { resourceUnavailable } from "./resources.ts";

export interface CatalogResult {
  readonly song: Song;
  readonly resources: readonly Resource[];
}

// 层级越小越靠前。歌曲和资源的关键词同级。
function songTier(text: SongSearchText | undefined, term: string) {
  if (text?.title.includes(term) || text?.aliases.includes(term)) return 0;
  if (text?.artist.includes(term)) return 1;
  if (text?.categoriesAndKeywords.includes(term)) return 2;
  return Infinity;
}

function resourceTier(text: ResourceSearchText | undefined, term: string) {
  if (text?.keywords.includes(term)) return 2;
  if (text?.titles.includes(term)) return 3;
  if (text?.uploaderAndTags.includes(term)) return 4;
  return Infinity;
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
 * - 分类和「未收录」看歌曲，人声、审核状态、UP 主看资源；不认识的筛选项忽略
 * - 歌曲自身可以命中全部词时列出所有符合筛选的资源，否则同一个版本必须补齐余下的词
 * - 每个词取结果中最靠前的命中层级，加总后再比曲名
 */
export function searchCatalog(
  index: CatalogIndex,
  query: string,
  selected: readonly string[],
): CatalogResult[] {
  const terms = searchTerms(query);
  const phrase = terms.join("");
  const required = [...groupFilterSelections(index.facets, selected).values()];
  const results: CatalogResult[] = [];
  const ranked: { result: CatalogResult; rank: readonly number[] }[] = [];

  for (const song of index.snapshot.songs) {
    const text = index.songText.get(song.id);
    const resourceTerms: string[] = [];
    let score = 0;
    for (const term of terms) {
      const tier = songTier(text, term);
      if (tier === Infinity) resourceTerms.push(term);
      else score += tier;
    }
    const own = index.songFacets.get(song.id) ?? none;
    const missing = required.filter(
      (group) =>
        !group.some(({ id, scope }) => scope === "song" && own.has(id)),
    );
    let resources = index.resourcesBySong.get(song.id) ?? [];
    if (missing.length) {
      resources = resources.filter((resource) => {
        const facets = index.resourceFacets.get(resource.id) ?? none;
        return missing.every((group) =>
          group.some(({ id, scope }) => scope === "resource" && facets.has(id)),
        );
      });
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
      const title = text?.title ?? foldText(song.title);
      ranked.push({
        result,
        rank: [score, ...rankTitle(title, terms, phrase)],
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
 * 与可用资源数（资源本身带这一项，或所在歌曲带）
 */
export function countFacets(
  index: CatalogIndex,
  results: readonly CatalogResult[],
): FilterCounts {
  const songs = new Map<string, number>(),
    resources = new Map<string, number>();
  function increment(target: Map<string, number>, ids: ReadonlySet<string>) {
    for (const id of ids) target.set(id, (target.get(id) ?? 0) + 1);
  }
  for (const { song, resources: rows } of results) {
    const inherited = index.songFacets.get(song.id) ?? none;
    const songIds = new Set(inherited);
    for (const resource of rows) {
      const own = index.resourceFacets.get(resource.id) ?? none;
      for (const id of own) songIds.add(id);
      if (resourceUnavailable(resource)) continue;
      increment(resources, new Set([...inherited, ...own]));
    }
    increment(songs, songIds);
  }
  return { songs, resources };
}
