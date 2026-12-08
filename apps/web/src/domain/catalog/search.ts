import type { CatalogIndex } from "./index.ts";
import type { Resource, Song } from "./model.ts";
import { foldText, matchesTerms, searchTerms } from "./text.ts";
import { groupFilterSelections } from "./facets.ts";
import type { FilterCounts } from "./facets.ts";
import { resourceUnavailable } from "./resources.ts";

export interface CatalogResult {
  readonly song: Song;
  readonly resources: readonly Resource[];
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
 * - 关键词命中歌曲（曲名、演唱者、别名）时列出全部资源，否则只列出标题命中的资源
 */
export function searchCatalog(
  index: CatalogIndex,
  query: string,
  selected: readonly string[],
): CatalogResult[] {
  const terms = searchTerms(query);
  const required = [...groupFilterSelections(index.facets, selected).values()];
  const results: CatalogResult[] = [];

  for (const song of index.snapshot.songs) {
    const songMatches = matchesTerms(
      [index.songText.get(song.id) ?? foldText(song.title)],
      terms,
    );
    const own = index.songFacets.get(song.id) ?? none;
    const missing = required.filter(
      (group) =>
        !group.some(({ id, scope }) => scope === "song" && own.has(id)),
    );
    const all = index.resourcesBySong.get(song.id) ?? [];
    const resources =
      songMatches && !missing.length
        ? all
        : all.filter(
            (resource) =>
              missing.every((group) =>
                group.some(
                  ({ id, scope }) =>
                    scope === "resource" &&
                    !!index.resourceFacets.get(resource.id)?.has(id),
                ),
              ) &&
              (songMatches ||
                matchesTerms(
                  [
                    index.songText.get(song.id) ?? "",
                    index.resourceTitles.get(resource.id) ??
                      foldText(resource.title),
                  ],
                  terms,
                )),
          );
    if (resources.length || (songMatches && !missing.length))
      results.push({ song, resources });
  }

  if (!terms.length) return results;
  const phrase = terms.join("");
  return results
    .map((result) => ({
      result,
      rank: rankTitle(
        index.songTitles.get(result.song.id) ?? "",
        terms,
        phrase,
      ),
    }))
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
