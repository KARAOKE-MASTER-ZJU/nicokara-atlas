import { vocals } from "@atlas/shared/rules/catalog";
import type { CategoryNode } from "./categories.ts";
import type {
  CatalogSnapshot,
  Category,
  Resource,
  SidebarScope,
  Song,
  VideoStatus,
  Vocal,
} from "./model.ts";
import { resourceUnavailable } from "./resources.ts";
import { uploaderName, uploaderNames } from "./snapshot.ts";
import { foldText, matchesTerms, searchTerms } from "./text.ts";

/**
 * 侧栏按维度筛选，筛选项都按数据现算，不存进曲库：
 * - 分类：歌曲的 categoryIds，按树显示
 * - 人声、审核状态：资源的 vocal、status 字段；曲目资源看歌曲有没有可用资源，链接状态看资源是否失效
 * - UP 主：资源的 uploaderMid
 * 筛选项 id 带上种类前缀，互不冲突；不认识的 id（如旧版本留下的）直接忽略
 */
export type FilterDimension = "categories" | "attributes" | "uploaders";
export const filterDimensions: readonly {
  readonly id: FilterDimension;
  readonly title: string;
}[] = [
  { id: "categories", title: "分类" },
  { id: "attributes", title: "属性" },
  { id: "uploaders", title: "UP主" },
];

export type FacetKind =
  "category" | "vocal" | "status" | "unrecorded" | "unavailable" | "uploader";
export interface Facet {
  readonly id: string;
  readonly kind: FacetKind;
  readonly name: string;
  readonly aliases: readonly string[];
  // 看歌曲还是看资源
  readonly scope: SidebarScope;
  // 人声、审核状态这类固定项的顺序
  readonly rank: number;
}

export const categoryFacet = (id: string) => "category:" + id;
export const vocalFacet = (vocal: Vocal) => "vocal:" + vocal;
export const statusFacet = (status: VideoStatus) => "status:" + status;
export const uploaderFacet = (mid: number) => "uploader:" + mid;
export const unrecordedFacet = "unrecorded";
export const unavailableFacet = "unavailable";

/** 分类筛选项 → 分类 id；不是分类时为 undefined */
export const categoryOfFacet = (id: string) =>
  id.startsWith("category:") ? id.slice("category:".length) : undefined;
/** 人声筛选项 → 人声；不是人声时为 undefined */
export const vocalOfFacet = (id: string) =>
  vocals.find((vocal) => vocalFacet(vocal) === id);
/** UP 主筛选项 → B 站 UID；不是 UP 主项时为 undefined */
export const uploaderOfFacet = (id: string) =>
  id.startsWith("uploader:") ? id.slice("uploader:".length) : undefined;
/**
 * 哪些 UP 主筛选项算「已订阅」：UP 主本人、合集、列表、视频分 P 均算（暂停也算）；
 * 收藏夹不算（ownerMid 是收藏夹主人，不是视频的 UP 主）
 */
export function subscribedUploaderFacets(
  subscriptions: readonly {
    readonly kind: string;
    readonly ownerMid: number | null;
  }[],
): Set<string> {
  const subscribed = new Set<string>();
  for (const { kind, ownerMid } of subscriptions)
    if (kind !== "favorite" && ownerMid !== null)
      subscribed.add(uploaderFacet(ownerMid));
  return subscribed;
}

export const vocalNames: Record<Vocal, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  unknown: "未标注Vocal",
};
export const statusNames: Record<VideoStatus, string> = {
  reviewed: "已审核",
  unreviewed: "未审核",
  pending: "待入库",
  rejected: "已排除",
};

const sections: Record<
  FacetKind,
  { readonly dimension: FilterDimension; readonly title: string }
> = {
  category: { dimension: "categories", title: "分类" },
  vocal: { dimension: "attributes", title: "人声" },
  status: { dimension: "attributes", title: "审核状态" },
  unrecorded: { dimension: "attributes", title: "曲目资源" },
  unavailable: { dimension: "attributes", title: "链接状态" },
  uploader: { dimension: "uploaders", title: "UP主" },
};
const sectionOrder: readonly FacetKind[] = [
  "category",
  "vocal",
  "status",
  "unrecorded",
  "unavailable",
  "uploader",
];

export const dimensionOf = (facet: Facet) => sections[facet.kind].dimension;

const fixed = (
  id: string,
  kind: FacetKind,
  name: string,
  rank: number,
): Facet => ({
  id,
  kind,
  name,
  aliases: [],
  scope: kind === "unrecorded" ? "song" : "resource",
  rank,
});

/** 曲库里的全部筛选项：每个分类、三种人声、四种审核状态、无可用资源、已失效和出现过的 UP 主 */
export function catalogFacets(snapshot: CatalogSnapshot) {
  const facets = new Map<string, Facet>();
  const add = (facet: Facet) => facets.set(facet.id, facet);
  for (const category of snapshot.categories)
    add({
      id: categoryFacet(category.id),
      kind: "category",
      name: category.name,
      aliases: category.aliases,
      scope: "song",
      rank: 0,
    });
  vocals.forEach((vocal, rank) =>
    add(fixed(vocalFacet(vocal), "vocal", vocalNames[vocal], rank)),
  );
  (Object.keys(statusNames) as VideoStatus[]).forEach((status, rank) =>
    add(fixed(statusFacet(status), "status", statusNames[status], rank)),
  );
  add(fixed(unrecordedFacet, "unrecorded", "无可用资源", 0));
  add(fixed(unavailableFacet, "unavailable", "已失效", 0));
  const names = uploaderNames(snapshot);
  for (const video of snapshot.videos)
    if (video.uploaderMid && !facets.has(uploaderFacet(video.uploaderMid)))
      add(
        fixed(
          uploaderFacet(video.uploaderMid),
          "uploader",
          uploaderName(names, video.uploaderMid),
          0,
        ),
      );
  return facets;
}

/**
 * 歌曲自身带的筛选项：认识的分类，以及没有可用资源时的「无可用资源」
 * （未挂歌的资源卡片不算无可用资源）
 */
export function songFacets(
  song: Song,
  categories: ReadonlyMap<string, Category>,
  recorded: boolean,
) {
  const ids = song.categoryIds
    .filter((id) => categories.has(id))
    .map(categoryFacet);
  if (!recorded && !song.unattached) ids.push(unrecordedFacet);
  return new Set(ids);
}

/** 资源自身带的筛选项：人声、审核状态、链接状态、UP 主 */
export function resourceFacets(video: Resource) {
  const ids = [vocalFacet(video.vocal), statusFacet(video.status)];
  if (resourceUnavailable(video)) ids.push(unavailableFacet);
  if (video.uploaderMid) ids.push(uploaderFacet(video.uploaderMid));
  return new Set(ids);
}

/**
 * 筛选组：组内任选其一（并集），组与组之间都要满足（交集）。
 * 人声、审核状态、曲目资源、链接状态、UP 主各是一组；分类例外，每个各成一组、全部都要满足：
 * 选「LoveLive!」和「偶像大师」找的是两边都有的歌。选上级分类不会自动包含下级
 * （歌曲加分类时会一并带上上级，所以选上级本来就能找到下级里的歌）
 */
export const selectionKey = (facet: Facet) =>
  facet.kind === "category" ? facet.id : facet.kind;

/** 把已选筛选项分成筛选组；不认识的 id 忽略 */
export function groupFilterSelections(
  facets: ReadonlyMap<string, Facet>,
  selected: readonly string[],
) {
  const groups = new Map<string, Facet[]>();
  for (const id of selected) {
    const facet = facets.get(id);
    if (!facet) continue;
    const key = selectionKey(facet);
    const members = groups.get(key);
    if (!members) groups.set(key, [facet]);
    else if (!members.includes(facet)) members.push(facet);
  }
  return groups;
}

export interface FilterCounts {
  songs: ReadonlyMap<string, number>;
  resources: ReadonlyMap<string, number>;
}

export interface FilterOption {
  readonly id: string;
  readonly name: string;
  readonly songs: number;
  readonly resources: number;
  // 分类树的层级（顶层为 0）与上级筛选项；其他筛选项都是 0 和 null
  readonly depth: number;
  readonly parent: string | null;
  // 列出的选项里有它的下级（可以折叠）
  readonly hasChildren: boolean;
}

export interface FilterOptionGroup {
  readonly key: FacetKind;
  readonly name: string;
  readonly labels: FilterOption[];
}

/**
 * 每个筛选项的数字按「去掉它自己所在的组」的筛选结果计，
 * 所以取交集时已选的项也不会因为是 0 而消失；
 * 被排除的项按「不排除它自己」的结果计，表示它排掉了多少
 * @param countWith 按给定的已选项和排除项重新筛一遍得到的计数
 */
export function countFilterOptions(
  facets: ReadonlyMap<string, Facet>,
  selected: readonly string[],
  excluded: readonly string[],
  current: FilterCounts,
  countWith: (
    selected: readonly string[],
    excluded: readonly string[],
  ) => FilterCounts,
) {
  const groups = groupFilterSelections(facets, selected);
  const counts = new Map<string, FilterCounts>();
  const cached = (key: string, count: () => FilterCounts) => {
    const value = counts.get(key) ?? count();
    counts.set(key, value);
    return value;
  };
  return (facet: Facet) => {
    if (excluded.includes(facet.id))
      return cached("excluded:" + facet.id, () =>
        countWith(
          selected,
          excluded.filter((id) => id !== facet.id),
        ),
      );
    const key = selectionKey(facet);
    const group = groups.get(key);
    if (!group) return current;
    return cached(key, () => {
      const own = new Set(group.map(({ id }) => id));
      return countWith(
        selected.filter((id) => !own.has(id)),
        excluded,
      );
    });
  };
}

/**
 * 侧栏当前维度下的筛选项
 * - 分类按树排列（同级按手动排序再按名字），有列出的下级时上级总是列出
 * - 人声、审核状态按固定顺序；UP 主按歌曲多少再按名字
 * - 曲库里有的项总是列出，当前结果里为 0 的只显示 0（面板里不可选），选了别的项也不会消失，免得列表跳动；
 *   已选和被排除的总是列出，方便取消；编辑模式列出全部
 * @param tree 按树展开的分类（categoryTree）
 * @param chosen 已选和被排除的筛选项
 */
export function makeFilterGroups(
  facets: ReadonlyMap<string, Facet>,
  tree: readonly CategoryNode[],
  chosen: ReadonlySet<string>,
  query: string,
  dimension: FilterDimension,
  baseline: FilterCounts,
  {
    countsForFacet = () => baseline,
    editing = false,
  }: {
    countsForFacet?: (facet: Facet) => FilterCounts;
    editing?: boolean;
  } = {},
): FilterOptionGroup[] {
  const terms = searchTerms(query);
  const option = (facet: Facet): FilterOption => {
    const count = countsForFacet(facet);
    return {
      id: facet.id,
      name: facet.name,
      songs: count.songs.get(facet.id) ?? 0,
      resources: count.resources.get(facet.id) ?? 0,
      depth: 0,
      parent: null,
      hasChildren: false,
    };
  };
  // 只看曲库里有没有，不看当前结果：选了别的项后数字可能变 0，但行留在原位
  const listed = (facet: Facet) =>
    matchesTerms([facet.name, ...facet.aliases].map(foldText), terms) &&
    (editing || chosen.has(facet.id) || !!baseline.songs.get(facet.id));

  if (dimension === "categories") {
    const labels = categoryOptions(facets, tree, option, listed);
    return labels.length || (editing && !terms.length)
      ? [{ key: "category", name: sections.category.title, labels }]
      : [];
  }
  const groups: FilterOptionGroup[] = [];
  for (const kind of sectionOrder) {
    if (sections[kind].dimension !== dimension) continue;
    const labels: { facet: Facet; item: FilterOption }[] = [];
    for (const facet of facets.values()) {
      if (facet.kind !== kind) continue;
      const item = option(facet);
      if (listed(facet)) labels.push({ facet, item });
    }
    labels.sort(
      (a, b) =>
        a.facet.rank - b.facet.rank ||
        (baseline.songs.get(b.item.id) ?? 0) -
          (baseline.songs.get(a.item.id) ?? 0) ||
        a.item.name.localeCompare(b.item.name, "zh-CN"),
    );
    if (labels.length)
      groups.push({
        key: kind,
        name: sections[kind].title,
        labels: labels.map(({ item }) => item),
      });
  }
  return groups;
}

/**
 * 分类树的选项：自己要列出、或有要列出的下级时列出，保持先序（下级紧跟上级）
 */
function categoryOptions(
  facets: ReadonlyMap<string, Facet>,
  tree: readonly CategoryNode[],
  option: (facet: Facet) => FilterOption,
  listed: (facet: Facet) => boolean,
) {
  const items = new Map<string, FilterOption>();
  const needed = new Set<string>();
  // 倒着走先序序列：下级都在上级之前处理，「要列出」能传给上级
  for (const node of [...tree].reverse()) {
    const id = node.category.id;
    const facet = facets.get(categoryFacet(id));
    if (!facet) continue;
    const item = option(facet);
    items.set(id, item);
    if (!needed.has(id) && !listed(facet)) continue;
    needed.add(id);
    if (node.parentId) needed.add(node.parentId);
  }
  const parents = new Set(
    tree.flatMap((node) =>
      needed.has(node.category.id) && node.parentId ? [node.parentId] : [],
    ),
  );
  return tree.flatMap((node) => {
    const item = items.get(node.category.id);
    if (!item || !needed.has(node.category.id)) return [];
    return [
      {
        ...item,
        depth: node.depth,
        parent: node.parentId ? categoryFacet(node.parentId) : null,
        hasChildren: parents.has(node.category.id),
      },
    ];
  });
}
