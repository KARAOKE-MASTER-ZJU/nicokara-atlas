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

/**
 * 按关键词与标签筛选歌曲及其资源
 * - 同一筛选分组内的标签任选其一，不同分组之间都要满足
 * - 歌曲层面的标签看歌曲，资源层面的标签看资源
 * - 关键词命中歌曲（曲名、演唱者、别名）时列出全部资源，否则只列出标题命中的资源
 */
export function searchCatalog(
  index: CatalogIndex,
  query: string,
  selected: readonly string[],
): CatalogResult[] {
  const terms = searchTerms(query);
  const required = [...groupFilterSelections(index.tags, selected).values()];
  const results: CatalogResult[] = [];

  for (const song of index.snapshot.songs) {
    const songMatches = matchesTerms(
      [index.songText.get(song.id) ?? foldText(song.title)],
      terms,
    );
    const missing = required.filter(
      (group) =>
        !group.some(
          ({ id, scope }) => scope === "song" && song.tagIds.includes(id),
        ),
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
                    scope === "video" && resource.tagIds.includes(id),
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

export function countCatalogTags(
  index: CatalogIndex,
  results: readonly CatalogResult[],
  scoped: boolean,
): FilterCounts {
  const songs = new Map<string, number>(),
    resources = new Map<string, number>();
  function add(
    target: Set<string>,
    labels: readonly string[],
    scope: "song" | "video",
  ) {
    for (const id of labels)
      if (!scoped || index.tags.get(id)?.scope === scope) target.add(id);
  }
  function increment(target: Map<string, number>, ids: ReadonlySet<string>) {
    for (const id of ids) target.set(id, (target.get(id) ?? 0) + 1);
  }
  for (const { song, resources: rows } of results) {
    const songTags = new Set<string>();
    add(songTags, song.tagIds, "song");
    const inherited = new Set(songTags);
    for (const resource of rows) {
      add(songTags, resource.tagIds, "video");
      if (resourceUnavailable(resource)) continue;
      const resourceTags = new Set(inherited);
      add(resourceTags, resource.tagIds, "video");
      increment(resources, resourceTags);
    }
    increment(songs, songTags);
  }
  return { songs, resources };
}
