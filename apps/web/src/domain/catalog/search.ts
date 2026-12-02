import type { CatalogIndex } from "./index.ts";
import type { Resource, Song, SongVersion, TagScope } from "./model.ts";
import { foldText, matchesTerms, searchTerms } from "./text.ts";
import { groupFilterSelections } from "./facets.ts";
import type { FilterCounts } from "./facets.ts";
import { resourceUnavailable } from "./resources.ts";

export interface CatalogResult {
  readonly song: Song;
  readonly versions: readonly {
    readonly version: SongVersion;
    readonly resources: readonly Resource[];
  }[];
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

export function searchCatalog(
  index: CatalogIndex,
  query: string,
  selected: readonly string[],
  { includeVersionless = false }: { includeVersionless?: boolean } = {},
): CatalogResult[] {
  const terms = searchTerms(query);
  const required = [...groupFilterSelections(index.tags, selected).values()];
  const results: CatalogResult[] = [];

  for (const song of index.snapshot.tracks) {
    const title = index.songTitles.get(song.id) ?? foldText(song.title);
    const titleMatches = matchesTerms([title], terms);
    const matches: { version: SongVersion; resources: readonly Resource[] }[] =
      [];
    const originals = index.versionsBySong.get(song.id) ?? [];
    for (const version of originals) {
      const all = index.resourcesByVersion.get(version.id) ?? [];
      const missing = required.filter(
        (group) =>
          !group.some(
            ({ id, scope }) =>
              ((scope === "track" || scope === "custom") &&
                song.tagIds.includes(id)) ||
              ((scope === "songVersion" || scope === "custom") &&
                version.tagIds.includes(id)),
          ),
      );
      const resources =
        titleMatches && !missing.length
          ? all
          : all.filter(
              (resource) =>
                missing.every((group) =>
                  group.some(
                    ({ id, scope }) =>
                      (scope === "video" || scope === "custom") &&
                      resource.tagIds.includes(id),
                  ),
                ) &&
                (titleMatches ||
                  matchesTerms(
                    [
                      title,
                      index.resourceTitles.get(resource.id) ??
                        foldText(resource.title),
                    ],
                    terms,
                  )),
            );
      if (resources.length || (titleMatches && !missing.length))
        matches.push({ version, resources });
    }
    const versionless =
      includeVersionless &&
      !originals.length &&
      titleMatches &&
      required.every((group) =>
        group.some(
          ({ id, scope }) =>
            (scope === "track" || scope === "custom") &&
            song.tagIds.includes(id),
        ),
      );
    if (matches.length || versionless)
      results.push({ song, versions: matches });
  }

  const unclassified = ({ song }: CatalogResult) =>
    Number(song.id === "unclassified-resources" || song.title === "未归类");
  if (!terms.length)
    return results.sort((a, b) => unclassified(a) - unclassified(b));
  const phrase = terms.join("");
  return results
    .map((result) => ({
      result,
      unclassified: unclassified(result),
      rank: rankTitle(
        index.songTitles.get(result.song.id) ?? "",
        terms,
        phrase,
      ),
    }))
    .sort((a, b) => {
      if (a.unclassified !== b.unclassified)
        return a.unclassified - b.unclassified;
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
    scope: TagScope,
  ) {
    for (const id of labels) {
      const tag = index.tags.get(id);
      if (!scoped || tag?.scope === scope || tag?.scope === "custom")
        target.add(id);
    }
  }
  function increment(target: Map<string, number>, ids: ReadonlySet<string>) {
    for (const id of ids) target.set(id, (target.get(id) ?? 0) + 1);
  }
  for (const { song, versions } of results) {
    const songTags = new Set<string>();
    if (!versions.length) add(songTags, song.tagIds, "track");
    for (const { version, resources: rows } of versions) {
      const inherited = new Set<string>();
      add(inherited, song.tagIds, "track");
      add(inherited, version.tagIds, "songVersion");
      for (const id of inherited) songTags.add(id);
      for (const resource of rows) {
        const resourceTags = new Set(inherited);
        add(songTags, resource.tagIds, "video");
        if (resourceUnavailable(resource)) continue;
        add(resourceTags, resource.tagIds, "video");
        increment(resources, resourceTags);
      }
    }
    increment(songs, songTags);
  }
  return { songs, resources };
}
