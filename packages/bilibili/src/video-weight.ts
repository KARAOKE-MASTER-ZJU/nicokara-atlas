import type { BilibiliPart, VideoWeightInput } from "./model.js";

// Shared by search, collection imports and the production refresh.
export const WEIGHT_VERSION = "favorites-time365-collection5-v1";
export function collectionSongKey(value: unknown) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[-_\s]k(?:[-_\s](?:off|on|1))?\s*$/u, " ")
    .replace(/_/gu, " ")
    .replace(
      /(?:on|off)[\s_-]*vocal|vocal[\s_-]*(?:on|off)|instrumental|\b(?:live|full|tv[\s_-]*size|ver(?:sion)?)\b|伴奏|消音版|原声版|字幕版/gu,
      " ",
    )
    .replace(/\((?:on|off|字幕|伴奏)\)/gu, " ")
    .replace(
      /(?:cd|live|现场|原版)?音(?:频|源)|(?:假名|罗马音|羅馬音|罗马字|羅馬字|平假名|片假名|汉字|漢字|中文|日文)?(?:注音|字幕)|\b(?:cd|pv|mv|romaji|hiragana|katakana)\b/gu,
      " ",
    )
    .replace(/^\s*(?:p\d+\s*[-.:、]|\d+[.:、])\s*/u, "")
    .replace(/[\p{P}\p{S}\s_]+/gu, "");
}
export function countCollectionSongs(
  parts: readonly Pick<BilibiliPart, "part">[] = [],
) {
  const keys = new Set(
    parts
      .map((part) => collectionSongKey(part.part))
      .filter((key) => key && !/^(?:p?\d+|on|off|live|cd|pv|mv)$/u.test(key)),
  );
  return Math.max(1, keys.size);
}
export function calculateVideoWeight(
  play: unknown,
  favorites: unknown,
  publishedDate: unknown,
  now = Date.now() / 1000,
  songCount = 1,
) {
  const published = Number(publishedDate);
  if (!Number.isFinite(published) || published <= 0) return 0;
  const ageDays = Math.max(0, (now - published) / 86400);
  const count = (value: unknown) =>
    Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  const songs = Math.max(1, count(songCount));
  const timeFactor = 0.5 + 0.5 * 2 ** (-ageDays / 365);
  const collectionFactor = (1 + Math.max(songs - 4, 0) / 4) ** -0.75;
  return Number((count(favorites) * timeFactor * collectionFactor).toFixed(2));
}
export function applyVideoWeight<T extends VideoWeightInput>(
  item: T,
  now = Date.now() / 1000,
  songCount = countCollectionSongs(item.parts),
) {
  const weightMetadata = {
    version: WEIGHT_VERSION,
    favorites: Math.max(0, Number(item.favorites) || 0),
    publishedDate: Number(item.publishedDate) || null,
    songCount,
    calculatedAt: new Date(now * 1000).toISOString(),
  };
  return {
    ...item,
    videoWeight: calculateVideoWeight(
      item.play,
      item.favorites,
      item.publishedDate,
      now,
      songCount,
    ),
    weightMetadata,
  };
}
