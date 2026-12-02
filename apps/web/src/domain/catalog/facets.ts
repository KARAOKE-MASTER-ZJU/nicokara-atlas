import type { SidebarScope, Tag } from "./model.ts";
import { foldText, matchesTerms, searchTerms } from "./text.ts";

export const filterDimensions = [
  { id: "series", title: "系列" },
  { id: "performers", title: "歌手" },
  { id: "attributes", title: "属性" },
  { id: "uploaders", title: "UP主" },
] as const;

export type FilterDimension = (typeof filterDimensions)[number]["id"];

export const sidebarGroups = {
  song: ["企划", "系列与组合", "歌手/乐队", "收录状态", "歌曲自定义"],
  resource: ["UP主", "人声", "视频类型", "审核状态", "个性化标签"],
  shared: ["自定义标签"],
} satisfies Record<SidebarScope, string[]>;

type SidebarGroups = Tag["deletedGroups"];

function defaultPlacement(tag: Tag): { scope: SidebarScope; group: string } {
  if (tag.id.startsWith("uploader-"))
    return { scope: "resource", group: "UP主" };
  if (["on", "off", "vocal-unmarked"].includes(tag.id))
    return { scope: "resource", group: "人声" };
  if (tag.id === "live") return { scope: "resource", group: "视频类型" };
  if (tag.id === "pending-review")
    return { scope: "resource", group: "审核状态" };
  if (tag.id.startsWith("performer-"))
    return { scope: "song", group: "歌手/乐队" };
  if (
    ["unrecorded", "new-recorded-song", "pending-resource-search"].includes(
      tag.id,
    )
  )
    return { scope: "song", group: "收录状态" };
  if (
    tag.scope === "track" &&
    (tag.category === "企划" || tag.id.startsWith("metadata-project:"))
  )
    return { scope: "song", group: "企划" };
  if (
    tag.scope === "track" &&
    (tag.category === "系列与组合" || tag.category === "シリーズ")
  )
    return { scope: "song", group: "系列与组合" };
  if (tag.id.startsWith("custom-") && !tag.sidebarScope)
    return { scope: "shared", group: "自定义标签" };
  if (tag.scope === "track" || tag.scope === "songVersion")
    return { scope: "song", group: tag.category || "歌曲自定义" };
  if (tag.scope === "video")
    return { scope: "resource", group: tag.category || "个性化标签" };
  return { scope: "shared", group: tag.category || "自定义标签" };
}

export function dimensionFor(
  scope: SidebarScope,
  group: string,
): FilterDimension {
  if (scope === "song") {
    if (group === "企划" || group === "系列与组合") return "series";
    if (group === "歌手/乐队") return "performers";
  }
  if (scope === "resource" && group === "UP主") return "uploaders";
  return "attributes";
}

const sidebarGroupKey = (scope: SidebarScope, group: string) =>
  scope + ":" + group;

export function placeTag(tag: Tag, deleted?: SidebarGroups) {
  const fallback = defaultPlacement(tag);
  const scope =
    tag.sidebarScope && Object.hasOwn(sidebarGroups, tag.sidebarScope)
      ? tag.sidebarScope
      : fallback.scope;
  const requested = tag.sidebarGroup || fallback.group;
  const group = deleted?.[scope]?.includes(requested) ? "其他标签" : requested;
  const dimension = dimensionFor(scope, group);
  const filterKey =
    dimension === "series" ? dimension : sidebarGroupKey(scope, group);
  return { scope, group, dimension, filterKey };
}

export function groupFilterSelections(
  tags: ReadonlyMap<string, Tag>,
  selected: readonly string[],
) {
  const deleted = tags.get("settings-sidebar-groups")?.deletedGroups;
  const groups = new Map<string, Tag[]>();
  for (const id of selected) {
    const tag = tags.get(id);
    if (!tag) continue;
    const { filterKey } = placeTag(tag, deleted);
    const members = groups.get(filterKey);
    if (members) members.push(tag);
    else groups.set(filterKey, [tag]);
  }
  return groups;
}

export interface FilterCounts {
  songs: ReadonlyMap<string, number>;
  resources: ReadonlyMap<string, number>;
}

interface FilterOption {
  readonly id: string;
  readonly name: string;
  readonly songs: number;
  readonly resources: number;
}

export interface FilterOptionGroup {
  readonly key: string;
  readonly name: string;
  readonly scope: SidebarScope;
  readonly labels: FilterOption[];
}

export function countFilterOptions(
  tags: ReadonlyMap<string, Tag>,
  selected: readonly string[],
  current: FilterCounts,
  countWith: (ids: readonly string[]) => FilterCounts,
) {
  const groups = groupFilterSelections(tags, selected);
  const counts = new Map<string, FilterCounts>();
  return (key: string) => {
    const group = groups.get(key);
    if (!group) return current;
    const cached = counts.get(key);
    if (cached) return cached;
    const excluded = new Set(group.map((tag) => tag.id));
    const count = countWith(selected.filter((id) => !excluded.has(id)));
    counts.set(key, count);
    return count;
  };
}

export function makeFilterGroups(
  tags: ReadonlyMap<string, Tag>,
  chosen: ReadonlySet<string>,
  query: string,
  dimension: FilterDimension,
  baseline: FilterCounts,
  {
    countsForGroup = () => baseline,
    editing = false,
    manualOrder = editing,
  }: {
    countsForGroup?: (key: string) => FilterCounts;
    editing?: boolean;
    manualOrder?: boolean;
  } = {},
) {
  const deleted = tags.get("settings-sidebar-groups")?.deletedGroups;
  const groups = new Map<string, FilterOptionGroup>();
  const terms = searchTerms(query);
  function groupFor(scope: SidebarScope, name: string) {
    const key = sidebarGroupKey(scope, name);
    const group = groups.get(key) ?? { key, name, scope, labels: [] };
    if (!groups.has(key)) groups.set(key, group);
    return group;
  }
  for (const scope of Object.keys(sidebarGroups) as SidebarScope[]) {
    for (const name of sidebarGroups[scope]) {
      if (
        dimensionFor(scope, name) === dimension &&
        !deleted?.[scope]?.includes(name)
      )
        groupFor(scope, name);
    }
  }
  for (const tag of tags.values()) {
    if (tag.id === "settings-sidebar-groups" || tag.mergedInto) continue;
    if (!editing && !baseline.songs.get(tag.id) && !chosen.has(tag.id))
      continue;
    const placement = placeTag(tag, deleted);
    if (
      placement.dimension !== dimension ||
      !matchesTerms([tag.name, ...(tag.aliases ?? [])].map(foldText), terms)
    )
      continue;
    const count = countsForGroup(placement.filterKey);
    const songs = count.songs.get(tag.id) ?? 0;
    if (!editing && dimension !== "attributes" && !songs) continue;
    groupFor(placement.scope, placement.group).labels.push({
      id: tag.id,
      name: tag.name,
      songs,
      resources: count.resources.get(tag.id) ?? 0,
    });
  }
  const visible = [...groups.values()].filter(
    (group) => group.labels.length || (editing && !terms.length),
  );
  if (dimension === "attributes")
    visible.sort(
      (a, b) => Number(b.name === "人声") - Number(a.name === "人声"),
    );
  for (const group of visible)
    group.labels.sort(
      (a, b) =>
        (manualOrder
          ? (tags.get(a.id)?.sidebarOrder ?? Infinity) -
            (tags.get(b.id)?.sidebarOrder ?? Infinity)
          : 0) ||
        (baseline.songs.get(b.id) ?? 0) - (baseline.songs.get(a.id) ?? 0) ||
        a.name.localeCompare(b.name),
    );
  return visible;
}
