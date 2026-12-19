import { artistNameKey, foldArtist } from "@/domain/catalog/text.ts";
import { localId } from "./document.ts";
import type { EditingArtist, LibraryDraft } from "./document.ts";
import { TAG_MAX_ITEMS, TAG_MAX_LENGTH, normalizeTagList } from "./tag-list.ts";

export const ARTIST_NAME_MAX_LENGTH = 200;

export interface ArtistDialogEntry {
  readonly key: string;
  readonly id: string | null;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly inTable: boolean;
}

export function findArtistByName(
  artists: readonly EditingArtist[],
  name: string,
): EditingArtist | undefined {
  const key = artistNameKey(name);
  if (!key) return undefined;
  return artists.find((artist) => artistNameKey(artist.name) === key);
}

/** 校验新建演唱者名称：必填、最长 200 字，判重与服务端 artist_name_key 一致。 */
export function validateArtistName(
  artists: readonly EditingArtist[],
  name: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "请填写名称";
  if (trimmed.length > ARTIST_NAME_MAX_LENGTH)
    return `名称最多 ${ARTIST_NAME_MAX_LENGTH} 字`;
  const clash = findArtistByName(artists, trimmed);
  if (clash) return `已有同名演唱者「${clash.name}」`;
  return null;
}

function cleanAliases(aliases: readonly string[]): string[] {
  const cleaned = normalizeTagList(aliases);
  if (cleaned.length > TAG_MAX_ITEMS)
    throw new Error(`别名最多 ${TAG_MAX_ITEMS} 项`);
  if (cleaned.some((item) => item.length > TAG_MAX_LENGTH))
    throw new Error(`单条别名最多 ${TAG_MAX_LENGTH} 字`);
  return cleaned;
}

/**
 * 保存某位演唱者的别名到草稿：
 * - 已有行：更新别名，清空时保留该行（aliases 设为 []），不删除。
 * - 尚无行：有别名才新建；别名清空时不新建空行。
 */
export function applyArtistAliases(
  draft: LibraryDraft,
  name: string,
  aliases: readonly string[],
): "created" | "updated" | "noop" {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("请填写名称");
  const cleaned = cleanAliases(aliases);
  const existing = findArtistByName(draft.artists, trimmed);
  if (existing) {
    existing.aliases = cleaned;
    return "updated";
  }
  if (!cleaned.length) return "noop";
  if (trimmed.length > ARTIST_NAME_MAX_LENGTH)
    throw new Error(`名称最多 ${ARTIST_NAME_MAX_LENGTH} 字`);
  draft.artists.push({
    id: localId("a"),
    name: trimmed,
    aliases: cleaned,
    updatedAt: "",
  });
  return "created";
}

/** 手动「新建」一条演唱者记录，按服务端规则判重。 */
export function createArtist(
  draft: LibraryDraft,
  name: string,
  aliases: readonly string[],
): EditingArtist {
  const issue = validateArtistName(draft.artists, name);
  if (issue) throw new Error(issue);
  const cleaned = cleanAliases(aliases);
  const created: EditingArtist = {
    id: localId("a"),
    name: name.trim(),
    aliases: cleaned,
    updatedAt: "",
  };
  draft.artists.push(created);
  return created;
}

/** 删除一条演唱者记录，不影响歌曲。 */
export function deleteArtist(draft: LibraryDraft, id: string): boolean {
  const index = draft.artists.findIndex((artist) => artist.id === id);
  if (index < 0) return false;
  draft.artists.splice(index, 1);
  return true;
}

/** 合并演唱者表与曲库歌曲中出现过的演唱者：有别名的在前，其余在后。 */
export function allArtistEntries(
  draft: Pick<LibraryDraft, "artists" | "songs">,
): ArtistDialogEntry[] {
  const map = new Map<string, ArtistDialogEntry>();
  for (const artist of draft.artists) {
    const key = artistNameKey(artist.name);
    if (!key || map.has(key)) continue;
    map.set(key, {
      key,
      id: artist.id,
      name: artist.name,
      aliases: artist.aliases,
      inTable: true,
    });
  }
  for (const song of draft.songs) {
    for (const credit of song.artists) {
      const name = credit.trim();
      const key = artistNameKey(name);
      if (!key || map.has(key)) continue;
      map.set(key, {
        key,
        id: null,
        name,
        aliases: [],
        inTable: false,
      });
    }
  }
  const withAliases: ArtistDialogEntry[] = [];
  const withoutAliases: ArtistDialogEntry[] = [];
  for (const entry of map.values()) {
    if (entry.aliases.length > 0) withAliases.push(entry);
    else withoutAliases.push(entry);
  }
  return [...withAliases, ...withoutAliases];
}

export interface ArtistDialogListing {
  readonly pinned: readonly ArtistDialogEntry[];
  readonly rest: readonly ArtistDialogEntry[];
  readonly filtered: readonly ArtistDialogEntry[];
}

/** 按搜索词或当前歌曲置顶规则构造弹窗展示列表。 */
export function artistDialogListing(
  draft: Pick<LibraryDraft, "artists" | "songs">,
  options: {
    readonly pinnedNames?: readonly string[];
    readonly query?: string;
  } = {},
): ArtistDialogListing {
  const all = allArtistEntries(draft);
  const query = options.query?.trim() ?? "";
  if (query) {
    const needle = foldArtist(query);
    const filtered = needle
      ? all.filter(
          (entry) =>
            foldArtist(entry.name).includes(needle) ||
            entry.aliases.some((alias) => foldArtist(alias).includes(needle)),
        )
      : all;
    return { pinned: [], rest: [], filtered };
  }
  const byKey = new Map(all.map((entry) => [entry.key, entry]));
  const pinned: ArtistDialogEntry[] = [];
  const pinnedKeys = new Set<string>();
  for (const raw of options.pinnedNames ?? []) {
    const name = raw.trim();
    const key = artistNameKey(name);
    if (!key || pinnedKeys.has(key)) continue;
    pinnedKeys.add(key);
    pinned.push(
      byKey.get(key) ?? {
        key,
        id: null,
        name,
        aliases: [],
        inTable: false,
      },
    );
  }
  const rest = all.filter((entry) => !pinnedKeys.has(entry.key));
  return { pinned, rest, filtered: [] };
}

/** 从歌曲行内编辑进入时，自动展开置顶演唱者里第一个没有别名的。 */
export function initialExpandedArtistKey(
  pinned: readonly ArtistDialogEntry[],
): string | null {
  return pinned.find((entry) => entry.aliases.length === 0)?.key ?? null;
}

export interface ArtistEditorSnapshot {
  readonly creating: boolean;
  readonly expandedKey: string | null;
  readonly newName: string;
  readonly aliases: readonly string[];
  readonly initialAliases: readonly string[];
  readonly aliasDraft: string;
}

/** 当前打开的行内编辑或新建表单里是否有未应用的改动。 */
export function hasUnsavedArtistEdit(state: ArtistEditorSnapshot): boolean {
  if (state.creating) {
    return (
      !!state.newName.trim() ||
      state.aliases.length > 0 ||
      !!state.aliasDraft.trim()
    );
  }
  if (state.expandedKey !== null) {
    const unchanged =
      state.aliases.length === state.initialAliases.length &&
      state.aliases.every(
        (item, index) => item === state.initialAliases[index],
      );
    return !unchanged || !!state.aliasDraft.trim();
  }
  return false;
}
