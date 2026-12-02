import type {
  Attribution,
  ResourcePart,
  SourceVideo,
  TrackIdentity,
  VersionIdentity,
  VideoTag,
} from "./resource-attribution.js";
interface TaggableVideo {
  id: string;
  title: string;
  url: string;
  tagIds: string[];
  sourceTitle?: string;
  sourcePartTitle?: string;
  duration?: unknown;
  durationScreened?: boolean;
}

import {
  planResourceAttribution,
  cleanResourceCaption,
  resourceFormatLabel,
  extractResourceSongTitle,
} from "./resource-attribution.js";
import { resourceIdentity } from "./search-rules.js";
import {
  inferVideoTags,
  inferSiblingVocalTags,
  screenVideoDurations,
} from "./tag-rules.js";

export function videoSourceTags(item: SourceVideo) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value)
    ? (value as (VideoTag | string)[])
        .map((tag) =>
          typeof tag === "string" ? tag : tag.tag_name || tag.name || "",
        )
        .filter(Boolean)
    : String(value)
        .split(/[,，;]/u)
        .filter(Boolean);
}

export function planSourceImport(
  tracks: readonly TrackIdentity[],
  item: SourceVideo,
  versions: readonly VersionIdentity[] = [],
) {
  return planResourceAttribution(
    tracks,
    { ...item, tags: videoSourceTags(item) },
    versions,
  );
}

// All consumers use the same attribution result; URL preparation cannot veto it.
export function prepareAssignedResourceParts(
  trackId: string,
  item: SourceVideo,
  plan: readonly Attribution[],
) {
  const sourceTags = videoSourceTags(item);
  return plan
    .filter((entry) => entry.trackId === trackId && entry.status === "matched")
    .map(({ part, versionId }) => ({
      ...part,
      versionId,
      sourceTags,
      url: `https://www.bilibili.com/video/${item.bvid}/${item.parts!.length > 1 ? `?p=${Number(part.page) || 1}` : ""}`,
    }));
}

export function prepareNewResourceParts(
  songName: string,
  item: SourceVideo,
  selectedParts: readonly ResourcePart[] | null = null,
  performerNames = item.performerNames || [],
) {
  const plan = planSourceImport(
    [{ id: "source-target", title: songName }],
    item,
    performerNames.map((displayName) => ({
      trackId: "source-target",
      displayName,
    })),
  );
  const selected =
    selectedParts && new Set(selectedParts.map((p) => Number(p.page) || 1));
  return prepareAssignedResourceParts("source-target", item, plan).filter(
    (p) => !selected || selected.has(Number(p.page) || 1),
  );
}

export function tagNewResources(
  added: TaggableVideo[],
  existing: readonly TaggableVideo[] = [],
  songNames: readonly string[] = [],
) {
  // Never mutate existing records, including sibling pages and their tag arrays.
  for (const video of added)
    video.tagIds = inferVideoTags(
      video.sourceTitle ?? video.title,
      video.sourcePartTitle || "",
      video.url,
      songNames,
    );
  const context = [...existing, ...added].map((video) => ({
    ...video,
    tagIds: [...(video.tagIds || [])],
  }));
  inferSiblingVocalTags(context);
  const byId = new Map(context.map((video) => [video.id, video]));
  for (const video of added) video.tagIds = byId.get(video.id)!.tagIds;
  for (const video of added)
    if (!video.tagIds.some((id) => id === "on" || id === "off"))
      video.tagIds.push("vocal-unmarked");
  screenVideoDurations(added);
}

export function isExistingResource(
  url: string,
  existing: readonly { url: string }[],
) {
  return existing.some(
    (video) => resourceIdentity(video.url) === resourceIdentity(url),
  );
}

export function sourceCandidateKey(value: unknown) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[（(][^）)]*(?:vocal|ハモリ|伴奏|原声|原聲)[^）)]*[）)]/giu, "")
    .replace(/[\p{P}\p{S}\s_]+/gu, "");
}

export function sourceCandidateSimilarity(
  left: string,
  right: string,
  { automatic = false } = {},
) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const a = [...left],
    b = [...right];
  if (automatic && Math.min(a.length, b.length) <= 4) return 0;
  if (!automatic && (left.includes(right) || right.includes(left))) return 0.9;
  if (Math.min(a.length, b.length) < 3 || Math.max(a.length, b.length) > 200)
    return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    previous = current;
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length);
}

export function sourceCandidateAllowed(query: string, track: TrackIdentity) {
  const title = sourceCandidateKey(track.title);
  return [...title].length !== 1 || sourceCandidateKey(query) === title;
}
export function sourceImportCandidates<T extends TrackIdentity>(
  tracks: readonly T[],
  query: string,
  {
    automatic = false,
    versions = [],
  }: { automatic?: boolean; versions?: readonly VersionIdentity[] } = {},
) {
  if (automatic) {
    const extracted = extractResourceSongTitle(query, tracks, versions);
    // The extractor only returns IDs from the supplied tracks.
    if (extracted.candidateIds.length)
      return extracted.candidateIds.map((id) => ({
        track: tracks.find((t) => t.id === id)!,
        score: 1,
        matchedName: extracted.field,
        kind: "完整歌名匹配",
        rule: extracted.rule,
      }));
    // Unknown export labels and failed credit parsing are not song names.
    if (extracted.status !== "extracted") return [];
    query = extracted.field;
  }
  const key = sourceCandidateKey(query);
  if (!key) return [];
  return tracks
    .filter(
      (track) =>
        track.id !== "unclassified-resources" &&
        track.title !== "未归类" &&
        sourceCandidateAllowed(query, track),
    )
    .map((track) => {
      const names = [track.title];
      let score = 0,
        matchedName = "";
      names.forEach((name) => {
        const nameKey = sourceCandidateKey(name);
        if (automatic && Math.min([...key].length, [...nameKey].length) <= 4)
          return;
        const similarity = sourceCandidateSimilarity(key, nameKey, {
          automatic,
        });
        if (similarity > score) {
          score = similarity;
          matchedName = name;
        }
      });
      const matchedKey = sourceCandidateKey(matchedName);
      const kind =
        key === matchedKey
          ? "精确匹配"
          : matchedKey.includes(key) || key.includes(matchedKey)
            ? "包含匹配"
            : "模糊匹配";
      return { track, score, matchedName, kind };
    })
    .filter((candidate) => candidate.score >= (automatic ? 0.85 : 0.55))
    .sort(
      (a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title),
    )
    .slice(0, 20);
}

export function sourceCandidateQuery(
  item: { readonly title: string },
  part: { readonly part?: string },
) {
  const title = cleanResourceCaption(part?.part);
  return !title ||
    resourceFormatLabel(title) ||
    /^(?:\d+月\d+日(?:\s*\(\d+\))?|现地mv|nicovideo[-_].*|_avs.*)$/iu.test(
      title,
    )
    ? item.title
    : title;
}
