import type { SidebarScope, Tag } from "./model.ts";
import { foldText, matchesTerms, searchTerms } from "./text.ts";

// performers 维度暂时没有数据（歌手只是演唱者文字），不显示成标签页；6b 侧栏换成分类树
export type FilterDimension =
  "series" | "performers" | "attributes" | "uploaders";
export const filterDimensions: readonly {
  readonly id: FilterDimension;
  readonly title: string;
}[] = [
  { id: "series", title: "企划" },
  { id: "attributes", title: "属性" },
  { id: "uploaders", title: "UP主" },
];

// 侧栏默认分组，编辑模式下即使为空也会显示：分类都在「企划」，其余是网页按数据派生的
export const sidebarGroups = {
  song: ["企划", "收录状态"],
  resource: ["UP主", "人声", "审核状态"],
} satisfies Record<SidebarScope, string[]>;

const defaultGroups = {
  song: {
    series: "企划",
    performer: "歌手/乐队",
    attribute: "歌曲自定义",
    uploader: "歌曲自定义",
    custom: "歌曲自定义",
  },
  video: {
    series: "个性化标签",
    performer: "个性化标签",
    attribute: "个性化标签",
    uploader: "UP主",
    custom: "个性化标签",
  },
} as const;

const dimensions = {
  series: "series",
  performer: "performers",
  uploader: "uploaders",
  attribute: "attributes",
  custom: "attributes",
} as const satisfies Record<Tag["kind"], FilterDimension>;

/**
 * 标签在侧栏中的位置：范围由标签本身决定，分组为空时按类型取默认分组
 * 系列类标签在侧栏共用一个分区，其余按「范围:分组」各成一组
 */
export function placeTag(tag: Tag) {
  const scope: SidebarScope = tag.scope === "video" ? "resource" : "song";
  const group = tag.group || defaultGroups[tag.scope][tag.kind];
  const dimension = dimensions[tag.kind];
  const filterKey = dimension === "series" ? dimension : scope + ":" + group;
  return { scope, group, dimension, filterKey };
}

/**
 * 把已选标签分成筛选组：组内任选其一（并集），组与组之间都要满足（交集）。
 * 企划 / 系列例外，每个各成一组、全部都要满足：选「LoveLive!」和「偶像大师」
 * 找的是两边都有的歌（如点歌合战）；分别看两个企划时各点一次就行
 */
export const selectionKey = (tag: Tag) => {
  const placed = placeTag(tag);
  return placed.dimension === "series" ? "series:" + tag.id : placed.filterKey;
};

export function groupFilterSelections(
  tags: ReadonlyMap<string, Tag>,
  selected: readonly string[],
) {
  const groups = new Map<string, Tag[]>();
  for (const id of selected) {
    const tag = tags.get(id);
    if (!tag) continue;
    const filterKey = selectionKey(tag);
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
  const groups = new Map<string, FilterOptionGroup>();
  const terms = searchTerms(query);
  function groupFor(scope: SidebarScope, name: string) {
    const key = scope + ":" + name;
    const group = groups.get(key) ?? { key, name, scope, labels: [] };
    if (!groups.has(key)) groups.set(key, group);
    return group;
  }
  for (const scope of Object.keys(sidebarGroups) as SidebarScope[]) {
    for (const name of sidebarGroups[scope]) {
      const kind = defaultKind(scope, name);
      if (kind && dimensions[kind] === dimension) groupFor(scope, name);
    }
  }
  for (const tag of tags.values()) {
    if (!editing && !baseline.songs.get(tag.id) && !chosen.has(tag.id))
      continue;
    const placement = placeTag(tag);
    if (
      placement.dimension !== dimension ||
      !matchesTerms([tag.name, ...(tag.aliases ?? [])].map(foldText), terms)
    )
      continue;
    // 已选的项按「去掉它自己所在的组」计数，所以取交集时也不会因为是 0 而消失
    const count = countsForGroup(selectionKey(tag));
    const songs = count.songs.get(tag.id) ?? 0;
    // 没有结果的项不列出；已选的总是列出，方便取消
    if (!editing && dimension !== "attributes" && !songs && !chosen.has(tag.id))
      continue;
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
          ? (tags.get(a.id)?.order ?? Infinity) -
            (tags.get(b.id)?.order ?? Infinity)
          : 0) ||
        (baseline.songs.get(b.id) ?? 0) - (baseline.songs.get(a.id) ?? 0) ||
        a.name.localeCompare(b.name),
    );
  return visible;
}

/** 默认分组对应的标签类型，决定它出现在哪个筛选维度下 */
const groupKinds: Record<string, Tag["kind"]> = {
  "song:企划": "series",
  "song:系列与组合": "series",
  "song:歌手/乐队": "performer",
  "song:收录状态": "attribute",
  "song:歌曲自定义": "custom",
  "resource:UP主": "uploader",
  "resource:人声": "attribute",
  "resource:视频类型": "attribute",
  "resource:审核状态": "attribute",
  "resource:个性化标签": "custom",
};
export const defaultKind = (scope: SidebarScope, group: string) =>
  groupKinds[scope + ":" + group];

/** 分组所属的筛选维度：默认分组按其类型，自定义分组归入「属性」 */
export function dimensionFor(
  scope: SidebarScope,
  group: string,
): FilterDimension {
  return dimensions[defaultKind(scope, group) ?? "custom"];
}
