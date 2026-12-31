import type { CatalogChange } from "@atlas/shared/rules/catalog";
import { ancestorsOf, compareSiblings } from "@/domain/catalog/categories.ts";
import type {
  EditingArtist,
  EditingCategory,
  EditingResource,
  EditingSong,
  LibraryDraft,
} from "./document.ts";

const songFields = [
  "title",
  "artists",
  "aliases",
  "keywords",
  "groupId",
  "note",
  "status",
  "categoryIds",
] as const;
const videoFields = [
  "songId",
  "note",
  "status",
  "vocal",
  "available",
  "keywords",
] as const;
const categoryFields = ["name", "aliases", "parentId"] as const;
const artistFields = ["name", "aliases"] as const;

function changedFields<T extends object, K extends keyof T>(
  before: T,
  after: T,
  fields: readonly K[],
) {
  const data: Partial<Pick<T, K>> = {};
  for (const field of fields)
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field]))
      data[field] = after[field];
  return Object.keys(data).length ? data : null;
}

const byId = <T extends { id: string }>(items: readonly T[]) =>
  new Map(items.map((item) => [item.id, item]));

/**
 * 比较编辑前后的曲库，得到提交给服务器的修改列表
 *
 * 顺序保证每一步在服务器上都成立：先建分类（上级在前）、改分类（换上级时不出现临时的环）、
 * 调各层顺序，
 * 再建歌曲、改资源（移动、排除），然后改歌曲，最后删歌曲（草稿里看不到的资源由服务器取下）
 * 和删分类（服务器连同整棵子树一起删，所以只删最上面的那个）。
 * 修改与删除都带上读取时的 updatedAt，别人先改过同一条时整批拒绝。
 */
export function draftChanges(
  original: LibraryDraft,
  draft: LibraryDraft,
): CatalogChange[] {
  const categoriesBefore = byId(original.categories),
    songsBefore = byId(original.songs),
    videosBefore = byId(original.videos);
  const categoriesAfter = byId(draft.categories),
    songsAfter = byId(draft.songs),
    videosAfter = byId(draft.videos);
  const createSongs: CatalogChange[] = [],
    updateSongs: CatalogChange[] = [],
    deleteSongs: CatalogChange[] = [],
    updateVideos: CatalogChange[] = [],
    excludeVideos: CatalogChange[] = [];

  for (const song of draft.songs) {
    const before = songsBefore.get(song.id);
    if (!before) {
      // 新歌不带状态，由服务器定（默认正常）
      createSongs.push({
        type: "song.create",
        id: song.id,
        data: Object.fromEntries(
          songFields
            .filter((field) => field !== "status")
            .map((field) => [field, song[field]]),
        ),
      });
      continue;
    }
    const data = changedFields<EditingSong, (typeof songFields)[number]>(
      before,
      song,
      songFields,
    );
    if (data)
      updateSongs.push({
        type: "song.update",
        id: song.id,
        expected: before.updatedAt,
        data,
      });
  }
  for (const song of original.songs)
    if (!songsAfter.has(song.id))
      deleteSongs.push({
        type: "song.delete",
        id: song.id,
        expected: song.updatedAt,
      });

  for (const video of draft.videos) {
    const before = videosBefore.get(video.id);
    if (!before) throw new Error("编辑模式不能新增资源");
    const data = changedFields<EditingResource, (typeof videoFields)[number]>(
      before,
      video,
      videoFields,
    );
    if (data)
      updateVideos.push({
        type: "video.update",
        id: video.id,
        expected: before.updatedAt,
        data,
      });
  }
  // 从曲库删除的资源放进「已排除」：真删的话，订阅下次完整扫描又会收录回来
  for (const video of original.videos)
    if (!videosAfter.has(video.id))
      excludeVideos.push({
        type: "video.update",
        id: video.id,
        expected: video.updatedAt,
        data: { status: "rejected" },
      });

  // 资源挂到新歌时，那首歌要先建好；分类改动先于使用它的歌曲
  const categories = categoryChanges(
    original.categories,
    draft.categories,
    categoriesBefore,
    categoriesAfter,
  );
  const artists = artistChanges(original.artists ?? [], draft.artists ?? []);
  return [
    ...categories.create,
    ...categories.update,
    ...categories.reorder,
    ...artists.remove,
    ...artists.create,
    ...artists.update,
    ...createSongs,
    ...excludeVideos,
    ...updateVideos,
    ...updateSongs,
    ...deleteSongs,
    ...categories.remove,
  ];
}

function artistChanges(
  before: readonly EditingArtist[],
  after: readonly EditingArtist[],
) {
  const byIdBefore = byId(before);
  const byIdAfter = byId(after);
  const remove: CatalogChange[] = [];
  const create: CatalogChange[] = [];
  const update: CatalogChange[] = [];

  for (const artist of before) {
    if (!byIdAfter.has(artist.id)) {
      remove.push({
        type: "artist.delete",
        id: artist.id,
        expected: artist.updatedAt,
      });
    }
  }
  for (const artist of after) {
    const prior = byIdBefore.get(artist.id);
    if (!prior) {
      create.push({
        type: "artist.create",
        id: artist.id,
        data: { name: artist.name, aliases: artist.aliases },
      });
      continue;
    }
    const data = changedFields<EditingArtist, (typeof artistFields)[number]>(
      prior,
      artist,
      artistFields,
    );
    if (data) {
      update.push({
        type: "artist.update",
        id: artist.id,
        expected: prior.updatedAt,
        data,
      });
    }
  }
  return { remove, create, update };
}

type CategoryMap = ReadonlyMap<string, EditingCategory>;

/** 分类的新建、修改、删除，按服务器能逐条接受的顺序排好 */
function categoryChanges(
  before: readonly EditingCategory[],
  after: readonly EditingCategory[],
  byIdBefore: CategoryMap,
  byIdAfter: CategoryMap,
) {
  const depth = (id: string, map: CategoryMap) => ancestorsOf(id, map).length;
  // 上级在前：新分类的上级也是新的时，要先建上级
  const create: CatalogChange[] = after
    .filter((item) => !byIdBefore.has(item.id))
    .sort((a, b) => depth(a.id, byIdAfter) - depth(b.id, byIdAfter))
    .map((item) => ({
      type: "category.create",
      id: item.id,
      data: categoryData(item),
    }));

  // 当前（服务器上）的上级：先是原来的，新建的按建好时的上级
  const parents = new Map(before.map((item) => [item.id, item.parentId]));
  for (const item of after)
    if (!byIdBefore.has(item.id)) parents.set(item.id, item.parentId);
  const pending = after.flatMap((item) => {
    const prior = byIdBefore.get(item.id);
    const data =
      prior &&
      changedFields<EditingCategory, (typeof categoryFields)[number]>(
        prior,
        item,
        categoryFields,
      );
    return prior && data ? [{ item, prior, data }] : [];
  });
  // 一次换上级要是会在服务器上临时成环（如两个分类互换上下级），先做别的
  const cycles = (id: string, parent: string | null | undefined) => {
    const seen = new Set<string>();
    for (let at = parent; at && !seen.has(at); at = parents.get(at)) {
      if (at === id) return true;
      seen.add(at);
    }
    return false;
  };
  const update: CatalogChange[] = [];
  const moves: { id: string; parentId: string | null }[] = [];
  while (pending.length) {
    const next = Math.max(
      0,
      pending.findIndex(
        ({ item, data }) =>
          data.parentId === undefined || !cycles(item.id, data.parentId),
      ),
    );
    const [{ item, prior, data }] = pending.splice(next, 1) as [
      (typeof pending)[number],
    ];
    if (data.parentId !== undefined) {
      parents.set(item.id, data.parentId);
      moves.push({ id: item.id, parentId: data.parentId ?? null });
    }
    update.push({
      type: "category.update",
      id: item.id,
      expected: prior.updatedAt,
      data: categoryData(data),
    });
  }

  // 服务器删分类时连同整棵子树一起删：上级也在删除之列的不再单独删（否则会是不存在）。
  // 按改完上级之后的树判断：删除前被挪出去的下级仍要单独删
  const deleted = new Set(
    before.filter((item) => !byIdAfter.has(item.id)).map((item) => item.id),
  );
  const coveredByAncestor = (id: string) => {
    const seen = new Set([id]);
    for (let at = parents.get(id); at && !seen.has(at); at = parents.get(at)) {
      if (deleted.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const remove: CatalogChange[] = before
    .filter((item) => deleted.has(item.id) && !coveredByAncestor(item.id))
    .map((item) => ({
      type: "category.delete",
      id: item.id,
      expected: item.updatedAt,
    }));

  // 服务器上新建、换上级的分类都排到那一层最后：照这个规则推出提交后每一层的顺序，
  // 和草稿里不一样的层再调一次顺序（删除在最后做，这里先不算要删的）
  const levels = new Map<string | null, string[]>();
  const put = (parentId: string | null, id: string) =>
    levels.set(parentId, [...(levels.get(parentId) ?? []), id]);
  for (const item of [...before].sort(compareSiblings))
    put(item.parentId ?? null, item.id);
  for (const item of after
    .filter((item) => !byIdBefore.has(item.id))
    .sort((a, b) => depth(a.id, byIdAfter) - depth(b.id, byIdAfter)))
    put(item.parentId ?? null, item.id);
  for (const { id, parentId } of moves) {
    for (const [key, ids] of levels)
      if (ids.includes(id))
        levels.set(
          key,
          ids.filter((item) => item !== id),
        );
    put(parentId, id);
  }
  const drafted = new Map<string | null, string[]>();
  for (const item of [...after].sort(compareSiblings))
    drafted.set(item.parentId ?? null, [
      ...(drafted.get(item.parentId ?? null) ?? []),
      item.id,
    ]);
  const reorder: CatalogChange[] = [];
  for (const [parentId, ids] of drafted) {
    const expected = (levels.get(parentId) ?? []).filter(
      (id) => !deleted.has(id),
    );
    if (expected.join("\n") !== ids.join("\n"))
      reorder.push({ type: "category.reorder", parentId, ids });
  }
  return { create, update, reorder, remove };
}

function categoryData(category: Partial<EditingCategory>) {
  const data: Record<string, unknown> = {};
  for (const field of categoryFields)
    if (category[field] !== undefined) data[field] = category[field];
  return data;
}
