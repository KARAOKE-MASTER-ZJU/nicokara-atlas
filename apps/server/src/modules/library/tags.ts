import { randomUUID } from "node:crypto";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { enforceResourceStatus } from "./availability.js";
import type { Library, Tag } from "../../types.js";
import type { LibraryData } from "./model.js";

export function enforceReviewTags(
  data: LibraryData,
  previous: LibraryData | null,
) {
  const reject = () => {
    throw Object.assign(new Error("待审核标签只能用于新加入的资源"), {
      status: 400,
    });
  };
  if (
    [...data.tracks, ...data.versions].some((item) =>
      item.tagIds?.includes("pending-review"),
    )
  )
    reject();
  const old = new Map(
    (previous?.videos || []).map((video) => [video.id, video]),
  );
  const oldUrls = new Set((previous?.videos || []).map((video) => video.url));
  for (const video of data.videos) {
    const original = old.get(video.id);
    const eligible = original
      ? original.reviewEligible === true
      : !oldUrls.has(video.url);
    if (
      video.tagIds?.includes("pending-review") &&
      !eligible &&
      !original?.tagIds?.includes("pending-review")
    )
      reject();
    if (eligible) video.reviewEligible = true;
    else delete video.reviewEligible;
  }
  const review = data.tags.find((tag) => tag.id === "pending-review");
  if (review) {
    if (!review.userEdited) review.name = "待审核";
    review.scope = "video";
  }
}
export function enforceRecordingStatus(data: LibraryData) {
  enforceResourceStatus(data);
  enforcePerformerTags(data);
  mergeUnclassifiedResources(data);
  updateUnrecordedTags(data);
  resolveMergedTagReferences(data);
}

// Once an unclassified resource has a song, keep the classified copy and its notes.
function mergeUnclassifiedResources(data: LibraryData) {
  const unknown = new Set(
    data.tracks
      .filter((t) => t.id === "unclassified-resources" || t.title === "未归类")
      .map((t) => t.id),
  );
  const unknownVersions = new Set(
    data.versions.filter((v) => unknown.has(v.trackId)).map((v) => v.id),
  );
  const classified = new Map(
    data.videos
      .filter((v) => !unknownVersions.has(v.songVersionId))
      .map((v) => [resourceIdentity(v.url), v]),
  );
  data.videos = data.videos.filter((video) => {
    const target =
      unknownVersions.has(video.songVersionId) &&
      classified.get(resourceIdentity(video.url));
    if (!target) return true;
    if (video.note && !String(target.note || "").includes(video.note))
      target.note = [target.note, video.note].filter(Boolean).join("\n");
    return false;
  });
}

function updateUnrecordedTags(data: LibraryData) {
  let tag = data.tags.find((item) => item.id === "unrecorded");
  if (!tag) {
    tag = { id: "unrecorded", name: "未收录", scope: "track" };
    data.tags.push(tag);
  }
  tag.scope = "track";
  if (!tag.userEdited)
    Object.assign(tag, { name: "未收录", category: "收录状态" });
  const resourceVersions = new Set(
    data.videos
      .filter((video) => video.available !== false)
      .map((video) => video.songVersionId),
  );
  const recorded = new Set(
    data.versions
      .filter((version) => resourceVersions.has(version.id))
      .map((version) => version.trackId),
  );
  for (const track of data.tracks) {
    track.tagIds = track.tagIds.filter((id) => id !== "unrecorded");
    if (!recorded.has(track.id)) track.tagIds.push("unrecorded");
  }
}

export function cleanupUnusedLibraryTags(data: LibraryData) {
  const used = new Set(
    [...data.tracks, ...data.versions, ...data.videos].flatMap(
      (item) => item.tagIds,
    ),
  );
  data.tags = data.tags.filter(
    (tag) => used.has(tag.id) || tag.userEdited || tag.sidebarGroup,
  );
}

const unknownPerformerNames = new Set(["未添加", "未标注", "未知"]);
function performerNames(displayName: string | undefined) {
  return [
    ...new Set(
      String(displayName || "")
        .split("、")
        .map((name) => name.trim())
        .filter(
          (name) =>
            name && !unknownPerformerNames.has(name) && name !== "待确认演唱者",
        ),
    ),
  ];
}

function normalizedName(name: string) {
  return String(name || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
}
function isPerformer(tag: Tag) {
  return (
    tag.id.startsWith("performer-") ||
    ["performer", "歌手/乐队"].includes(tag.category || "")
  );
}

function indexPerformers(data: Library) {
  const placeholders = new Set([
    "performer-unadded",
    ...data.tags
      .filter(
        (tag) =>
          ["performer", "歌手/乐队"].includes(tag.category || "") &&
          unknownPerformerNames.has(tag.name),
      )
      .map((tag) => tag.id),
  ]);
  const performerIds = new Set(
    data.tags.filter(isPerformer).map((tag) => tag.id),
  );
  const activeIds = new Set(
    data.tags
      .filter((tag) => isPerformer(tag) && !tag.mergedInto)
      .map((tag) => tag.id),
  );
  const byName = new Map<string, Tag>();
  for (const tag of data.tags) {
    if (
      activeIds.has(tag.id) &&
      !placeholders.has(tag.id) &&
      !byName.has(normalizedName(tag.name))
    )
      byName.set(normalizedName(tag.name), tag);
  }
  function idForName(name: string): string {
    const key = normalizedName(name);
    const existing = byName.get(key);
    if (existing) return existing.id;
    const tag: Tag = {
      id: "performer-local-" + randomUUID(),
      name,
      category: "performer",
      scope: "songVersion",
      tagIds: [],
    };
    data.tags.push(tag);
    byName.set(key, tag);
    performerIds.add(tag.id);
    activeIds.add(tag.id);
    return tag.id;
  }
  return { placeholders, performerIds, activeIds, idForName };
}

export function enforcePerformerTags(data: Library) {
  const { placeholders, performerIds, activeIds, idForName } =
    indexPerformers(data);
  const creditedTracks = new Map<string, boolean>();
  for (const version of data.versions) {
    const names = performerNames(version.displayName);
    if (names.length) {
      const actual = (version.tagIds || []).filter(
        (id) => !placeholders.has(id) && activeIds.has(id),
      );
      // Existing curated performer tags take precedence over credits inferred from a display name.
      const ids = actual.length ? actual : names.map(idForName);
      version.tagIds = [
        ...new Set([
          ...(version.tagIds || []).filter((id) => !placeholders.has(id)),
          ...ids,
        ]),
      ];
    }
    const credited = (version.tagIds || []).some(
      (id) => !placeholders.has(id) && performerIds.has(id),
    );
    creditedTracks.set(
      version.trackId,
      creditedTracks.get(version.trackId) !== false && credited,
    );
  }
  for (const track of data.tracks) {
    if (creditedTracks.get(track.id))
      track.tagIds = (track.tagIds || []).filter((id) => !placeholders.has(id));
  }
}

export function enforceUploaderTags(
  data: LibraryData,
  previous: LibraryData | null = null,
) {
  const originals = new Map((previous?.videos || []).map((v) => [v.id, v]));
  for (const video of data.videos) {
    const old = originals.get(video.id);
    if (old) {
      video.uploaderId = old.uploaderId ?? null;
      video.uploader = old.uploader || "";
    }
    video.tagIds = video.tagIds.filter((id) => !id.startsWith("uploader-"));
    if (!/^[1-9][0-9]*$/.test(String(video.uploaderId ?? ""))) continue;
    const id = `uploader-${video.uploaderId}`;
    let tag = data.tags.find((t) => t.id === id);
    if (!tag) {
      tag = {
        id,
        name: video.uploader || `UID ${video.uploaderId}`,
        scope: "video",
      };
      data.tags.push(tag);
    }
    if (!tag.userEdited)
      Object.assign(tag, {
        name: video.uploader || `UID ${video.uploaderId}`,
        category: "UP主",
      });
    Object.assign(tag, {
      scope: "video",
      uploaderId: String(video.uploaderId),
    });
    video.tagIds.push(id);
  }
  resolveMergedTagReferences(data);
  const used = new Set(data.videos.flatMap((v) => v.tagIds));
  data.tags = data.tags.filter(
    (t) => !t.id.startsWith("uploader-") || used.has(t.id) || t.mergedInto,
  );
}

export function resolveMergedTagReferences(data: LibraryData) {
  const redirects = new Map(
    data.tags.filter((t) => t.mergedInto).map((t) => [t.id, t.mergedInto!]),
  );
  function canonicalId(id: string): string {
    const visited = new Set<string>();
    let next = redirects.get(id);
    while (next !== undefined && !visited.has(id)) {
      visited.add(id);
      id = next;
      next = redirects.get(id);
    }
    return id;
  }

  for (const item of [
    ...(data.tracks || []),
    ...(data.versions || []),
    ...data.videos,
  ]) {
    item.tagIds = [...new Set((item.tagIds || []).map(canonicalId))];
  }
}
