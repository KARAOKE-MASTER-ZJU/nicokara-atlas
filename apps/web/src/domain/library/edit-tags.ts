import { placeTag, sidebarGroups } from "@/domain/catalog/facets.ts";
import type { SidebarScope, Song, Tag } from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import { isDerivedTag, vocalOfTag } from "@/domain/catalog/snapshot.ts";
import type { EditingTag, LibraryDraft } from "./document.ts";

const normalized = (name: string) =>
  name.normalize("NFKC").trim().toLowerCase();

/** 可以从歌曲或资源上手动摘掉的标签：UP 主、「未收录」和审核状态由数据决定 */
export const removable = (id: string, tags?: ReadonlyMap<string, Tag>) =>
  !isDerivedTag(id) &&
  !id.startsWith("uploader-") &&
  tags?.get(id)?.kind !== "uploader";

const placed = (tag: EditingTag) =>
  placeTag({ ...tag, scope: tag.scope ?? "song" });

// 草稿里的标签都是服务器的分类（歌曲用，放在「企划」分组），分组与上下级在 6b 换成分类树
export const categoryGroup = "企划";

export function makeTag(data: LibraryDraft, name: string, id: string) {
  const next = name.trim();
  if (!next) throw new Error("请填写标签文字");
  if (data.tags.some((tag) => normalized(tag.name) === normalized(next)))
    throw new Error("该标签已经存在");
  const tag: EditingTag = {
    id,
    name: next,
    scope: "song",
    kind: "series",
    group: null,
    order: null,
    aliases: [],
    updatedAt: "",
  };
  data.tags.push(tag);
  return tag;
}

export function groupsIn(data: LibraryDraft, scope: SidebarScope) {
  return [
    ...new Set([
      ...sidebarGroups[scope],
      ...data.tags
        .map(placed)
        .filter((place) => place.scope === scope)
        .map((place) => place.group),
    ]),
  ];
}

export function groupMembers(
  data: LibraryDraft,
  scope: SidebarScope,
  name: string,
) {
  return data.tags.filter((tag) => {
    const position = placed(tag);
    return position.scope === scope && position.group === name;
  });
}

function used(data: LibraryDraft, id: string) {
  return [...data.songs, ...data.videos].some((item) =>
    item.tagIds.includes(id),
  );
}

/** 分类只能放在「企划」分组；其余分组都是按数据派生的（人声、UP 主、审核状态等） */
function setGroup(tag: EditingTag, scope: SidebarScope, group: string) {
  if (scope !== "song" || group !== categoryGroup)
    throw new Error("分类只能放在「企划」里；分组与上下级之后在分类树里调整");
  tag.scope = "song";
  tag.group = null;
}

export function moveTag(
  data: LibraryDraft,
  id: string,
  scope: SidebarScope,
  group: string,
  before?: string,
) {
  const tag = data.tags.find((item) => item.id === id);
  if (!tag || !group.trim() || id === before) return;
  const peers = groupMembers(data, scope, group)
    .filter((item) => item.id !== id)
    .sort(
      (a, b) =>
        (a.order ?? Infinity) - (b.order ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
  const position = peers.findIndex((item) => item.id === before);
  peers.splice(position < 0 ? peers.length : position, 0, tag);
  setGroup(tag, scope, group);
  peers.forEach((item, i) => {
    item.order = i;
  });
}

/** 删除分组：组内标签移到另一个分组 */
export function deleteTagGroup(
  data: LibraryDraft,
  scope: SidebarScope,
  group: string,
  destination: string,
) {
  const members = groupMembers(data, scope, group);
  if (members.length && (!destination.trim() || destination === group))
    throw new Error("请选择迁移标签的分组");
  for (const tag of members) setGroup(tag, scope, destination);
}

/**
 * 修改标签名称、分组与别名；改成已有标签的名字时合并进那个标签
 * @returns 修改后仍存在的标签 id
 */
export function editTag(
  data: LibraryDraft,
  id: string,
  name: string,
  group: string,
  aliases: readonly string[],
) {
  const source = data.tags.find((item) => item.id === id);
  if (!source || !name.trim() || !group.trim())
    throw new Error("请填写标签文字和分组");
  const existing = data.tags.find(
    (item) => item.id !== id && normalized(item.name) === normalized(name),
  );
  if (existing) {
    existing.aliases = [
      ...new Set(
        [
          ...existing.aliases,
          ...source.aliases,
          ...aliases,
          source.name,
        ].filter(
          (alias) => alias && normalized(alias) !== normalized(existing.name),
        ),
      ),
    ];
    for (const item of [...data.songs, ...data.videos])
      item.tagIds = [
        ...new Set(item.tagIds.map((tag) => (tag === id ? existing.id : tag))),
      ];
    data.tags = data.tags.filter((item) => item.id !== id);
    return existing.id;
  }
  const position = placed(source);
  source.name = name.trim();
  source.aliases = [...new Set(aliases)];
  if (position.group !== group) moveTag(data, id, position.scope, group);
  return id;
}

/** 歌曲卡片上可编辑的歌曲标签 */
export function relatedTagIds(
  song: Song | undefined,
  tags: ReadonlyMap<string, Tag>,
) {
  return (song?.tagIds ?? []).filter(
    (id) => tags.get(id)?.scope === "song" && removable(id, tags),
  );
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

export function batchTags(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const { songs, videos } = selectedItems(data, picks);
  const selected = new Set(
    [...songs, ...videos].flatMap((item) => item.tagIds),
  );
  return data.tags
    .filter((tag) => selected.has(tag.id) && removable(tag.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function removeTags(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  ids: readonly string[],
) {
  const remove = new Set(ids.filter((id) => removable(id)));
  const { songs, videos } = selectedItems(data, picks);
  let changed = 0;
  for (const item of [...songs, ...videos]) {
    const next = item.tagIds.filter((id) => !remove.has(id));
    if (item.tagIds.length !== next.length) {
      item.tagIds = next;
      changed++;
    }
  }
  return changed;
}

/**
 * 把标签挂到目标上：分类挂到选中的歌曲；人声标签拖到资源上是改人声
 * （选中歌曲时改它的全部资源）
 * @returns 实际改动的记录数
 */
export function assignTag(
  data: LibraryDraft,
  target: CatalogPick,
  id: string,
  selection: readonly CatalogPick[] = [],
) {
  const picks = selection.length ? selection : [target];
  const { songs, videos } = selectedItems(data, picks);
  // 人声标签是按 vocal 字段派生的：拖到资源上就是改人声
  const vocal = vocalOfTag(id);
  if (vocal) {
    const targets = videos.filter((item) => item.vocal !== vocal);
    for (const item of targets) item.vocal = vocal;
    return targets.length;
  }
  const tag = data.tags.find((item) => item.id === id);
  if (!tag || !removable(id)) return 0;
  let changed = 0;
  for (const item of songs) {
    const labels = [...new Set([...item.tagIds, id])];
    if (
      labels.length !== item.tagIds.length ||
      labels.some((label, i) => label !== item.tagIds[i])
    ) {
      item.tagIds = labels;
      changed++;
    }
  }
  return changed;
}

/** 保存前去掉新建后没有用上的标签 */
export function prepareTags(data: LibraryDraft) {
  data.tags = data.tags.filter(
    (tag) => tag.updatedAt || (tag.scope && used(data, tag.id)),
  );
}
