export interface LibraryRecords {
  readonly tags: readonly {
    readonly id: string;
    readonly name: string;
    readonly scope: "track" | "songVersion" | "video" | "custom";
  }[];
  readonly tracks: readonly {
    readonly id: string;
    readonly title: string;
    readonly aliases: readonly string[];
    readonly tagIds: readonly string[];
  }[];
  readonly versions: readonly {
    readonly id: string;
    readonly trackId: string;
    readonly displayName: string;
    readonly tagIds: readonly string[];
  }[];
  readonly videos: readonly {
    readonly id: string;
    readonly songVersionId: string;
    readonly title: string;
    readonly url: string;
    readonly tagIds: readonly string[];
  }[];
}

export interface AtlasBackup {
  readonly format: "nicokara-atlas-backup";
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly library: LibraryRecords;
  readonly favorites: readonly string[];
  readonly favoritesOwner?: string | null;
  readonly preferences: { readonly pageSize: number };
}

type ValidationRecord = {
  id: string;
  tagIds?: string[];
  scope?: string;
  name?: string;
  title?: string;
  aliases?: string[];
  trackId?: string;
  displayName?: string;
  songVersionId?: string;
  url?: string;
};

// Pure backup validation; every check completes before any current data is replaced.
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const hasControlCharacters = (value: string) =>
  [...value].some((char) => char.charCodeAt(0) < 32);
function validateLibrary<T extends LibraryRecords>(library: T): T;
function validateLibrary(library: unknown): LibraryRecords;
function validateLibrary(library: unknown): LibraryRecords {
  if (!library || typeof library !== "object")
    throw new Error("备份缺少曲库数据");
  const groups = library as Record<keyof LibraryRecords, ValidationRecord[]>;
  const ids = {} as Record<keyof LibraryRecords, Set<string>>;
  for (const group of ["tags", "tracks", "versions", "videos"] as const) {
    if (!Array.isArray(groups[group]))
      throw new Error(`备份缺少 ${group} 列表`);
    ids[group] = new Set();
    for (const item of groups[group]) {
      if (
        !item ||
        typeof item.id !== "string" ||
        !item.id ||
        /[\s"'<>&]/u.test(item.id) ||
        hasControlCharacters(item.id) ||
        ids[group].has(item.id)
      )
        throw new Error(`${group} 包含无效或重复 ID`);
      ids[group].add(item.id);
      if (
        group !== "tags" &&
        (!Array.isArray(item.tagIds) ||
          item.tagIds.some((id) => typeof id !== "string"))
      )
        throw new Error(`${group} 标签列表格式不正确`);
    }
  }
  for (const tag of groups.tags) {
    if (
      typeof tag.name !== "string" ||
      !["track", "songVersion", "video", "custom"].includes(tag.scope!)
    )
      throw new Error("标签名称或作用层级不正确");
  }
  for (const track of groups.tracks) {
    if (
      typeof track.title !== "string" ||
      !Array.isArray(track.aliases) ||
      track.aliases.some((alias) => typeof alias !== "string")
    )
      throw new Error("歌曲名称或别名格式不正确");
  }
  for (const version of groups.versions) {
    if (
      !ids.tracks.has(version.trackId!) ||
      typeof version.displayName !== "string"
    )
      throw new Error("原唱指向不存在的歌曲或名称无效");
  }
  for (const video of groups.videos) {
    if (
      !ids.versions.has(video.songVersionId!) ||
      typeof video.title !== "string" ||
      typeof video.url !== "string"
    )
      throw new Error("视频信息无效或指向不存在的原唱");
    if (video.url) {
      if (/["'<>]/u.test(video.url) || hasControlCharacters(video.url))
        throw new Error("视频链接包含无效字符");
      let parsed;
      try {
        parsed = new URL(video.url);
      } catch {
        throw new Error("视频链接格式不正确");
      }
      if (!["http:", "https:"].includes(parsed.protocol))
        throw new Error("视频链接必须使用 HTTP 或 HTTPS");
    }
  }
  for (const group of ["tracks", "versions", "videos"] as const)
    for (const item of groups[group]) {
      if (item.tagIds!.some((id) => !ids.tags.has(id)))
        throw new Error(`${group} 引用了不存在的标签`);
    }
  return clone(library) as LibraryRecords;
}
function parse(input: unknown): AtlasBackup {
  const value = input as AtlasBackup | null | undefined;
  if (
    !value ||
    value.format !== "nicokara-atlas-backup" ||
    value.schemaVersion !== 1
  )
    throw new Error("不是受支持的 NICOKARA ATLAS 完整备份");
  const library = validateLibrary(value.library);
  // Keep stale favorite IDs too: a shared-library change can temporarily hide a previously saved song.
  if (
    !Array.isArray(value.favorites) ||
    value.favorites.some((id) => typeof id !== "string" || !id)
  )
    throw new Error("收藏列表格式不正确");
  if (value.favoritesOwner != null && typeof value.favoritesOwner !== "string")
    throw new Error("收藏用户格式不正确");
  const pageSize = value.preferences?.pageSize;
  if (pageSize === undefined || ![20, 50, 100, 500, 1000].includes(pageSize))
    throw new Error("分页设置格式不正确");
  return { ...clone(value), library };
}
function create(
  library: LibraryRecords,
  favorites: readonly string[],
  preferences: AtlasBackup["preferences"],
  favoritesOwner: string | null = null,
) {
  return parse({
    format: "nicokara-atlas-backup",
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    library,
    favorites,
    favoritesOwner,
    preferences,
  });
}

export { validateLibrary, parse, create };
