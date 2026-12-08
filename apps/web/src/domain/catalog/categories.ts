import type { Category } from "./model.ts";

type Lookup = ReadonlyMap<string, Pick<Category, "id" | "parentId">>;

/** 同级分类的顺序：先按手动排序（为空排在最后），再按名字 */
export const compareSiblings = (
  a: Pick<Category, "name" | "order">,
  b: Pick<Category, "name" | "order">,
) =>
  (a.order ?? Infinity) - (b.order ?? Infinity) ||
  a.name.localeCompare(b.name, "zh-CN");

/** 分类自己在一个环里（数据出错时可能出现）：沿上级走会回到自己 */
function inCycle(id: string, categories: Lookup) {
  const seen = new Set<string>();
  let parent = categories.get(id)?.parentId ?? null;
  while (parent && categories.has(parent) && !seen.has(parent)) {
    if (parent === id) return true;
    seen.add(parent);
    parent = categories.get(parent)?.parentId ?? null;
  }
  return false;
}

/** 分类在树里的上级：上级不存在或成环时当作顶层 */
export function parentOf(id: string, categories: Lookup) {
  const parent = categories.get(id)?.parentId ?? null;
  return parent && categories.has(parent) && !inCycle(id, categories)
    ? parent
    : null;
}

/**
 * 分类的上级链，近的在前（不含自己）
 * @param id 分类 id
 */
export function ancestorsOf(id: string, categories: Lookup) {
  const chain: string[] = [];
  let parent = parentOf(id, categories);
  while (parent && parent !== id && !chain.includes(parent)) {
    chain.push(parent);
    parent = parentOf(parent, categories);
  }
  return chain;
}

/** 分类的全部下级（不含自己） */
export function descendantsOf(
  id: string,
  categories: Iterable<Pick<Category, "id" | "parentId">>,
) {
  const lookup = new Map([...categories].map((item) => [item.id, item]));
  const result = new Set<string>();
  for (const item of lookup.values())
    if (item.id !== id && ancestorsOf(item.id, lookup).includes(id))
      result.add(item.id);
  return result;
}

/**
 * 加上分类的同时补上它的全部上级（已有的不重复）；之后可以再单独去掉任何一个
 * @param current 已有的分类 id，顺序保持不变
 * @param id 要加的分类；不存在时原样返回
 */
export function withAncestors(
  current: readonly string[],
  id: string,
  categories: Lookup,
) {
  if (!categories.has(id)) return [...current];
  const added = [...ancestorsOf(id, categories).reverse(), id];
  return [...new Set([...current, ...added])];
}

export interface CategoryNode<T extends Category = Category> {
  readonly category: T;
  readonly depth: number;
  // 树里的上级（上级缺失或成环时为空，当作顶层）
  readonly parentId: string | null;
  readonly hasChildren: boolean;
}

/**
 * 把分类排成树并按先序展开：下级紧跟在上级后面，同级按 compareSiblings 排
 * 上级不存在或成环的分类当作顶层，保证每个分类恰好出现一次
 */
export function categoryTree<T extends Category>(
  categories: readonly T[],
): CategoryNode<T>[] {
  const lookup = new Map(categories.map((item) => [item.id, item]));
  const children = new Map<string | null, T[]>();
  for (const item of categories) {
    const parent = parentOf(item.id, lookup);
    const list = children.get(parent);
    if (list) list.push(item);
    else children.set(parent, [item]);
  }
  for (const list of children.values()) list.sort(compareSiblings);
  const result: CategoryNode<T>[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const category of children.get(parent) ?? []) {
      result.push({
        category,
        depth,
        parentId: parent,
        hasChildren: children.has(category.id),
      });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 0);
  return result;
}

/** 分类的完整路径名（「上级 / 下级」） */
export function categoryPath(
  id: string,
  categories: ReadonlyMap<string, Category>,
) {
  return [...ancestorsOf(id, categories).reverse(), id]
    .map((item) => categories.get(item)?.name ?? item)
    .join(" / ");
}
