import type { ImportArtist } from "./model.ts";

/** 名字比对和本站一致：NFKC、去掉全部空白、转小写（「唐 可可」与「唐可可」是同一个名字） */
export const artistKey = (name: string) =>
  name.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

/** 来源原文去首尾空白；声优名再去掉 Moenotes 的「CV. 」前缀 */
export const artistText = (value: unknown) =>
  typeof value === "string" ? value.normalize("NFC").trim() : "";
export const voiceName = (value: unknown) =>
  artistText(value).replace(/^CV\s*[.．:：]\s*/i, "");

// 本站的上限：每个演唱者最多 50 项别名、每项最多 200 字
const MAX_ALIASES = 50;
const MAX_LENGTH = 200;

/**
 * 整理成交给本站的演唱者：同名（按 artistKey）的行合并别名，保持先后。
 * 别名去掉空项、和名字同名的、彼此同名的；一项别名都没有的行不交（只为搜索服务）
 */
export function mergeArtists(rows: readonly ImportArtist[]): ImportArtist[] {
  const merged = new Map<
    string,
    { name: string; aliases: string[]; seen: Set<string> }
  >();
  for (const row of rows) {
    const name = artistText(row.name);
    if (!name || name.length > MAX_LENGTH) continue;
    const key = artistKey(name);
    const entry = merged.get(key) ?? {
      name,
      aliases: [],
      seen: new Set([key]),
    };
    merged.set(key, entry);
    for (const value of row.aliases) {
      const alias = artistText(value);
      const aliasKey = artistKey(alias);
      if (!alias || alias.length > MAX_LENGTH || entry.seen.has(aliasKey))
        continue;
      entry.seen.add(aliasKey);
      if (entry.aliases.length < MAX_ALIASES) entry.aliases.push(alias);
    }
  }
  return [...merged.values()]
    .filter((entry) => entry.aliases.length)
    .map(({ name, aliases }) => ({ name, aliases }));
}
