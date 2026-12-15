import {
  ancestorsOf,
  categoryPath,
  categoryTree,
  compareSiblings,
  descendantsOf,
  withAncestors,
} from "@/domain/catalog/categories.ts";
import type { Vocal } from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { EditingCategory, LibraryDraft } from "./document.ts";

const normalized = (name: string) =>
  name.normalize("NFKC").trim().toLowerCase();
const lookup = (data: LibraryDraft) =>
  new Map(data.categories.map((item) => [item.id, item]));
const find = (data: LibraryDraft, id: string) => {
  const category = data.categories.find((item) => item.id === id);
  if (!category) throw new Error("分类不存在");
  return category;
};
const siblings = (data: LibraryDraft, parentId: string | null) =>
  data.categories.filter((item) => (item.parentId ?? null) === parentId);
/** 排到这一层最后的位置（和服务器新建、换上级时一样） */
const endOf = (data: LibraryDraft, parentId: string | null) =>
  Math.max(-1, ...siblings(data, parentId).map((item) => item.position)) + 1;
/** 换上级，排到新一层最后 */
function reparent(
  data: LibraryDraft,
  category: EditingCategory,
  parentId: string | null,
) {
  if ((category.parentId ?? null) === parentId) return;
  category.position = endOf(data, parentId);
  category.parentId = parentId;
}

/** 新建或改名时，分类名和所有别名在整份草稿里只能各出现一次。 */
function checkCategoryNames(
  data: LibraryDraft,
  name: string,
  aliases: readonly string[],
  except?: string,
) {
  const next = name.trim();
  if (!next) throw new Error("请填写分类名称");
  const owners = new Map<string, string>();
  for (const category of data.categories) {
    if (category.id === except) continue;
    for (const label of [category.name, ...category.aliases])
      owners.set(normalized(label), category.name);
  }
  const nextAliases = aliases.map((alias) => alias.trim()).filter(Boolean);
  for (const label of [next, ...nextAliases]) {
    const key = normalized(label);
    const owner = owners.get(key);
    if (owner !== undefined)
      throw new Error(`「${label}」和分类「${owner}」的名字或别名重复`);
    owners.set(key, next);
  }
  return { name: next, aliases: nextAliases };
}

/** 上级要存在，且不能是自己或自己的下级 */
function checkParent(data: LibraryDraft, id: string, parentId: string | null) {
  if (parentId === null) return;
  if (!data.categories.some((item) => item.id === parentId))
    throw new Error("上级分类不存在");
  if (parentId === id || descendantsOf(id, data.categories).has(parentId))
    throw new Error("不能把分类放到它自己的下级里");
}

export function makeCategory(
  data: LibraryDraft,
  name: string,
  id: string,
  parentId: string | null = null,
) {
  checkParent(data, id, parentId);
  const category: EditingCategory = {
    id,
    ...checkCategoryNames(data, name, []),
    parentId,
    position: endOf(data, parentId),
    updatedAt: "",
  };
  data.categories.push(category);
  return category;
}

/**
 * 可以选作上级的分类：去掉自己和自己的下级（选它们会成环），按树排列
 * @param id 要设上级的分类；新建时为空
 */
export function parentChoices(data: LibraryDraft, id?: string) {
  const excluded = id
    ? new Set([id, ...descendantsOf(id, data.categories)])
    : new Set<string>();
  return categoryChoices(data).filter((item) => !excluded.has(item.id));
}

/** 选择器里的分类：按树排列，带完整路径 */
export function categoryChoices(data: Pick<LibraryDraft, "categories">) {
  const map = new Map(data.categories.map((item) => [item.id, item]));
  return categoryTree(data.categories).map(({ category, depth }) => ({
    id: category.id,
    name: category.name,
    depth,
    path: categoryPath(category.id, map),
  }));
}

/**
 * 分类放到哪：某个分类前面 / 后面（和它同一层），或某个上级里的最后（null 是顶层）
 */
export type CategoryPlace =
  { before: string } | { after: string } | { inside: string | null };

/** 某一层的分类按显示顺序排好，可以去掉一个 */
export function orderedSiblings(
  data: LibraryDraft,
  parentId: string | null,
  except?: string,
) {
  return siblings(data, parentId)
    .filter((item) => item.id !== except)
    .sort(compareSiblings);
}

/** 移动分类，并按新顺序给那一层重新编号 */
export function moveCategory(
  data: LibraryDraft,
  id: string,
  place: CategoryPlace,
) {
  const category = find(data, id);
  const anchor =
    "inside" in place
      ? null
      : find(data, "before" in place ? place.before : place.after);
  if (anchor?.id === id) return;
  const parentId = anchor
    ? (anchor.parentId ?? null)
    : (place as { inside: string | null }).inside;
  checkParent(data, id, parentId);
  const peers = orderedSiblings(data, parentId, id);
  const at = anchor
    ? peers.indexOf(anchor) + ("after" in place ? 1 : 0)
    : peers.length;
  peers.splice(at, 0, category);
  category.parentId = parentId;
  peers.forEach((item, i) => {
    item.position = i;
  });
}

/** 改分类的名称、别名和上级；换上级时排到新一层最后 */
export function editCategory(
  data: LibraryDraft,
  id: string,
  {
    name,
    aliases,
    parentId,
  }: { name: string; aliases: readonly string[]; parentId: string | null },
) {
  const category = find(data, id);
  checkParent(data, id, parentId);
  Object.assign(category, checkCategoryNames(data, name, aliases, id));
  reparent(data, category, parentId);
}

/**
 * 把 source 合并进 target：歌曲改挂 target，source 的名字和别名成为 target 的别名，
 * source 的下级改挂到 target 下（会成环的改挂到 source 原来的上级），然后删掉 source
 * @returns 合并进去的分类 id
 */
export function mergeCategory(
  data: LibraryDraft,
  source: string,
  target: string,
) {
  const from = find(data, source),
    into = find(data, target);
  if (source === target) throw new Error("请选择要合并进去的另一个分类");
  into.aliases = [
    ...new Set(
      [...into.aliases, from.name, ...from.aliases].filter(
        (alias) => alias.trim() && normalized(alias) !== normalized(into.name),
      ),
    ),
  ];
  const map = lookup(data);
  const aboveTarget = new Set([target, ...ancestorsOf(target, map)]);
  // 按原来的顺序依次排到新一层最后
  for (const child of orderedSiblings(data, source))
    reparent(
      data,
      child,
      aboveTarget.has(child.id) ? (from.parentId ?? null) : target,
    );
  for (const song of data.songs)
    if (song.categoryIds.includes(source))
      song.categoryIds = [
        ...new Set(
          song.categoryIds.map((item) => (item === source ? target : item)),
        ),
      ];
  data.categories = data.categories.filter((item) => item.id !== source);
  return target;
}

/** 分类连同它的全部下级 */
const subtree = (data: LibraryDraft, id: string) =>
  new Set([id, ...descendantsOf(id, data.categories)]);

/** 删除分类：连同它的全部下级一起删，歌曲上去掉这些分类 */
export function deleteCategory(data: LibraryDraft, id: string) {
  find(data, id);
  const removed = subtree(data, id);
  for (const song of data.songs)
    if (song.categoryIds.some((item) => removed.has(item)))
      song.categoryIds = song.categoryIds.filter((item) => !removed.has(item));
  data.categories = data.categories.filter((item) => !removed.has(item.id));
}

/** 删除确认里说明的影响：一共删几个分类（含下级），涉及几首歌 */
export function categoryUsage(data: LibraryDraft, id: string) {
  const removed = subtree(data, id);
  return {
    categories: removed.size,
    songs: data.songs.filter((song) =>
      song.categoryIds.some((item) => removed.has(item)),
    ).length,
  };
}

function selectedItems(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const cards = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const videos = new Set(
    picks.filter((item) => item.kind === "video").map((item) => item.id),
  );
  return {
    songs: data.songs.filter((item) => cards.has(item.id)),
    videos: data.videos.filter(
      (item) =>
        videos.has(item.id) ||
        cards.has(item.id) ||
        (item.songId !== null && cards.has(item.songId)),
    ),
  };
}

/**
 * 给选中的歌曲加分类，同时补上它的全部上级；之后仍可以单独去掉任何一个
 * @returns 实际改动的歌曲数
 */
export function addCategory(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  id: string,
) {
  const map = lookup(data);
  if (!map.has(id)) return 0;
  let changed = 0;
  for (const song of selectedItems(data, picks).songs) {
    const next = withAncestors(song.categoryIds, id, map);
    if (next.length !== song.categoryIds.length) {
      song.categoryIds = next;
      changed++;
    }
  }
  return changed;
}

/**
 * 改资源的人声（选中歌曲时改它的资源）
 * @param visible 当前筛选下列出的资源；给了就只改其中的，被筛掉的不动
 * @returns 实际改动的资源数
 */
export function setVocal(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  vocal: Vocal,
  visible?: ReadonlySet<string>,
) {
  const targets = selectedItems(data, picks).videos.filter(
    (item) => item.vocal !== vocal && (!visible || visible.has(item.id)),
  );
  for (const item of targets) item.vocal = vocal;
  return targets.length;
}

/** 歌曲上的分类，按树的顺序；不认识的 id 不列出 */
export function songCategories(
  data: Pick<LibraryDraft, "categories">,
  categoryIds: readonly string[],
) {
  const assigned = new Set(categoryIds);
  return categoryChoices(data).filter((item) => assigned.has(item.id));
}

/** 批量移除时可选的分类：选中歌曲上挂着的 */
export function batchCategories(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
) {
  return songCategories(
    data,
    selectedItems(data, picks).songs.flatMap((song) => song.categoryIds),
  );
}

/** @returns 实际改动的歌曲数 */
export function removeCategories(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  ids: readonly string[],
) {
  const remove = new Set(ids);
  let changed = 0;
  for (const song of selectedItems(data, picks).songs) {
    const next = song.categoryIds.filter((id) => !remove.has(id));
    if (next.length !== song.categoryIds.length) {
      song.categoryIds = next;
      changed++;
    }
  }
  return changed;
}
