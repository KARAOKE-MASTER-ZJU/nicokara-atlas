import type { CatalogResult } from "@/domain/catalog/search.ts";

export function groupFavoriteItems(
  itemIds: readonly string[],
  songIdByItem: ReadonlyMap<string, string>,
) {
  const groups = new Map<string, string[]>();
  for (const itemId of itemIds) {
    const songId = songIdByItem.get(itemId);
    if (!songId) continue;
    const group = groups.get(songId);
    if (group) group.push(itemId);
    else groups.set(songId, [itemId]);
  }
  return groups;
}

export function projectFavorites(
  results: readonly CatalogResult[],
  ids: ReadonlySet<string>,
  order: readonly string[],
) {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return results
    .flatMap((result) => {
      const versions = result.versions.flatMap((entry) => {
        if (ids.has(result.song.id) || ids.has(entry.version.id))
          return [entry];
        const resources = entry.resources.filter((resource) =>
          ids.has(resource.id),
        );
        return resources.length ? [{ ...entry, resources }] : [];
      });
      return versions.length ? [{ song: result.song, versions }] : [];
    })
    .sort(
      (a, b) =>
        (ranks.get(a.song.id) ?? order.length) -
        (ranks.get(b.song.id) ?? order.length),
    );
}

export function numberFavoriteSongs(
  original: readonly string[],
  numbers: ReadonlyMap<string, string>,
) {
  const known = new Set(original),
    used = new Set<number>(),
    assigned: { id: string; number: number }[] = [];
  for (const [id, raw] of numbers) {
    if (!known.has(id)) continue;
    const number = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || number > original.length)
      throw new Error("编号应为 1 到 " + original.length + " 的整数");
    if (used.has(number))
      throw new Error("编号 " + number + " 重复，请使用不同编号");
    used.add(number);
    assigned.push({ id, number });
  }
  assigned.sort((a, b) => a.number - b.number);
  const selected = new Set(assigned.map((item) => item.id));
  return [
    ...assigned.map((item) => item.id),
    ...original.filter((id) => !selected.has(id)),
  ];
}

export function moveFavoriteSong(
  order: readonly string[],
  id: string,
  target: string,
  after: boolean,
) {
  if (id === target || !order.includes(id) || !order.includes(target))
    return order;
  const next = order.filter((item) => item !== id);
  next.splice(next.indexOf(target) + Number(after), 0, id);
  return next.every((item, index) => item === order[index]) ? order : next;
}

export function commitFavoriteOrder(
  order: readonly string[],
  groups: ReadonlyMap<string, readonly string[]>,
  base: readonly string[],
) {
  const known = order.flatMap((id) => groups.get(id) ?? []);
  const included = new Set(known);
  return [...known, ...base.filter((id) => !included.has(id))];
}
