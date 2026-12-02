export function localCollections<
  T extends { readonly id: string; readonly itemIds: readonly string[] },
>(collections: readonly T[], restored: readonly string[]) {
  const idsByCollection = new Map(
    collections.map((folder) => [folder.id, new Set(folder.itemIds)]),
  );
  const assigned = new Set(collections.flatMap((folder) => folder.itemIds));
  const ids = [...new Set(restored)];
  return collections.map((folder) => ({
    ...folder,
    itemIds: ids.filter(
      (id) =>
        idsByCollection.get(folder.id)?.has(id) ||
        (folder.id === "default" && !assigned.has(id)),
    ),
  }));
}
