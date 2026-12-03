import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import type { LibraryDraft } from "./document.ts";

function identity(value: string) {
  try {
    const url = new URL(value);
    if (
      url.hostname === "bilibili.com" ||
      url.hostname.endsWith(".bilibili.com")
    )
      return resourceIdentity(value);
    url.hash = "";
    return url.href;
  } catch {
    return value;
  }
}

export function searchMoveTargets(
  data: CatalogSnapshot,
  sourceId: string,
  search: string,
) {
  const fold = (value: string) => value.normalize("NFKC").toLowerCase();
  const terms = fold(search).trim().split(/\s+/u).filter(Boolean);
  const originals = new Map<string, string[]>();
  for (const version of data.versions) {
    const names = originals.get(version.trackId) ?? [];
    if (!names.length) originals.set(version.trackId, names);
    names.push(version.displayName);
  }
  return data.tracks.flatMap((track) => {
    if (track.id === sourceId) return [];
    const names = originals.get(track.id) ?? [];
    const words = fold([track.title, ...track.aliases, ...names].join(" "));
    return terms.every((term) => words.includes(term))
      ? [
          {
            id: track.id,
            label: track.title + " · " + (names.join("、") || "尚未设置原唱"),
          },
        ]
      : [];
  });
}

export function moveResource(
  data: LibraryDraft,
  videoId: string,
  targetId: string,
  versionId: string,
  createId: () => string,
) {
  const video = data.videos.find((item) => item.id === videoId);
  const source =
    video && data.versions.find((item) => item.id === video.songVersionId);
  if (!video || !source) throw new Error("资源或原唱已不存在，请刷新后重试");
  const track = data.tracks.find((item) => item.id === targetId);
  if (!track) throw new Error("目标歌曲已不存在，请重新选择");
  if (source.trackId === track.id) throw new Error("请选择其他歌曲条目");
  const choices = data.versions.filter((item) => item.trackId === track.id);
  let target = choices.find((item) => item.id === versionId);
  if (choices.length && !target) throw new Error("请选择目标歌曲的原唱");
  if (!choices.length && versionId)
    throw new Error("目标原唱已不存在，请重新选择");
  const targetIds = new Set(choices.map((item) => item.id)),
    key = identity(video.url);
  const duplicateIn = (ids: ReadonlySet<string>) =>
    data.videos.some(
      (item) =>
        item.id !== video.id &&
        ids.has(item.songVersionId) &&
        identity(item.url) === key,
    );
  if (duplicateIn(targetIds))
    throw new Error("目标歌曲已包含同一资源，未移动或删除任何资源");
  if (track.id === "unclassified-resources" || track.title === "未归类") {
    const known = new Set(
      data.tracks
        .filter(
          (item) =>
            item.id !== "unclassified-resources" && item.title !== "未归类",
        )
        .map((item) => item.id),
    );
    const classifiedIds = new Set(
      data.versions
        .filter((item) => known.has(item.trackId))
        .map((item) => item.id),
    );
    if (duplicateIn(classifiedIds))
      throw new Error(
        "该资源还在其他歌曲中，请选择具体歌曲，避免移入未归类后被自动合并",
      );
  }
  if (!target) {
    target = {
      id: "version-moved-" + createId(),
      displayName: source.displayName || "待确认原唱",
      trackId: track.id,
      tagIds: [...source.tagIds],
      note: source.note || "",
    };
    data.versions.push(target);
  }
  video.songVersionId = target.id;
  return { track, version: target };
}
