import type { CatalogChange } from "@atlas/shared/rules/catalog";
import type {
  EditingResource,
  EditingSong,
  EditingTag,
  LibraryDraft,
} from "./document.ts";

const songFields = [
  "title",
  "artist",
  "aliases",
  "keywords",
  "groupId",
  "note",
  "status",
  "tagIds",
] as const;
const videoFields = [
  "songId",
  "note",
  "status",
  "vocal",
  "available",
  "keywords",
] as const;
// 草稿里的标签就是服务器的分类（网页派生的筛选项不进草稿）
const tagFields = ["name", "aliases", "order", "parentId"] as const;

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
 * 草稿沿用网页的标签模型：标签写成服务器的分类（category.*），歌曲的 tagIds 写成 categoryIds。
 * 顺序保证每一步在服务器上都成立：先建分类和歌曲，再改资源（移动、删除），
 * 然后改歌曲，最后删歌曲（此时它的资源已经移走或删掉）和删分类。
 * 修改与删除都带上读取时的 updatedAt，别人先改过同一条时整批拒绝。
 */
export function draftChanges(
  original: LibraryDraft,
  draft: LibraryDraft,
): CatalogChange[] {
  const tagsBefore = byId(original.tags),
    songsBefore = byId(original.songs),
    videosBefore = byId(original.videos);
  const tagsAfter = byId(draft.tags),
    songsAfter = byId(draft.songs),
    videosAfter = byId(draft.videos);
  const createTags: CatalogChange[] = [],
    updateTags: CatalogChange[] = [],
    deleteTags: CatalogChange[] = [],
    createSongs: CatalogChange[] = [],
    updateSongs: CatalogChange[] = [],
    deleteSongs: CatalogChange[] = [],
    updateVideos: CatalogChange[] = [],
    deleteVideos: CatalogChange[] = [];

  for (const tag of draft.tags) {
    const before = tagsBefore.get(tag.id);
    if (!before) {
      if (!tag.scope) continue;
      createTags.push({
        type: "category.create",
        id: tag.id,
        data: categoryData(tag),
      });
      continue;
    }
    const data = changedFields<EditingTag, (typeof tagFields)[number]>(
      before,
      tag,
      tagFields,
    );
    if (data)
      updateTags.push({
        type: "category.update",
        id: tag.id,
        expected: before.updatedAt,
        data: categoryData(data),
      });
  }
  for (const tag of original.tags)
    if (!tagsAfter.has(tag.id))
      deleteTags.push({
        type: "category.delete",
        id: tag.id,
        expected: tag.updatedAt,
      });

  for (const song of draft.songs) {
    const before = songsBefore.get(song.id);
    if (!before) {
      // 新歌不带状态，由服务器定（默认正常）
      createSongs.push({
        type: "song.create",
        id: song.id,
        data: songData(
          Object.fromEntries(
            songFields
              .filter((field) => field !== "status")
              .map((field) => [field, song[field]]),
          ),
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
        data: songData(data),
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
  for (const video of original.videos)
    if (!videosAfter.has(video.id))
      deleteVideos.push({
        type: "video.delete",
        id: video.id,
        expected: video.updatedAt,
      });

  // 资源挂到新歌时，那首歌要先建好；标签改动先于使用它的记录
  return [
    ...createTags,
    ...updateTags,
    ...createSongs,
    ...deleteVideos,
    ...updateVideos,
    ...updateSongs,
    ...deleteSongs,
    ...deleteTags,
  ];
}

function categoryData(tag: Partial<EditingTag>) {
  const data: Record<string, unknown> = {};
  for (const field of tagFields)
    if (tag[field] !== undefined) data[field] = tag[field];
  return data;
}

function songData(song: Partial<EditingSong>) {
  const { tagIds, ...rest } = song;
  return tagIds === undefined ? rest : { ...rest, categoryIds: tagIds };
}
