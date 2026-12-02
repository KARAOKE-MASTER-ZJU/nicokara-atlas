import { randomUUID } from "node:crypto";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { enforceResourceStatus } from "../resources/resource-status.js";
import type { Library, Tag } from "../../types.js";
import type { LibraryData, LibraryTag } from "./model.js";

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
  resolveMergedTagReferences(data);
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

export function enforcePerformerTags(data: Library) {
  const placeholders = new Set([
    "performer-unadded",
    ...data.tags
      .filter(
        (tag) =>
          ["performer", "歌手/乐队"].includes(tag.category || "") &&
          ["未添加", "未标注", "未知"].includes(tag.name),
      )
      .map((tag) => tag.id),
  ]);
  const key = (value: string) =>
    String(value || "")
      .normalize("NFKC")
      .trim()
      .toLowerCase();
  const isPerformer = (tag: Tag) =>
    tag.id.startsWith("performer-") ||
    ["performer", "歌手/乐队"].includes(tag.category || "");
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
      !byName.has(key(tag.name))
    )
      byName.set(key(tag.name), tag);
  }
  const creditedTracks = new Map<string, boolean>();
  for (const version of data.versions) {
    const names = [
      ...new Set(
        String(version.displayName || "")
          .split("、")
          .map((name) => name.trim())
          .filter(
            (name) =>
              name &&
              !["未添加", "未标注", "未知", "待确认演唱者"].includes(name),
          ),
      ),
    ];
    if (names.length) {
      const actual = (version.tagIds || []).filter(
        (id) => !placeholders.has(id) && activeIds.has(id),
      );
      const ids = actual.length
        ? actual
        : names.map((name) => {
            let tag = byName.get(key(name));
            if (!tag) {
              tag = {
                id: "performer-local-" + randomUUID(),
                name,
                category: "performer",
                scope: "songVersion",
                tagIds: [],
              };
              data.tags.push(tag);
              byName.set(key(name), tag);
              performerIds.add(tag.id);
              activeIds.add(tag.id);
            }
            return tag.id;
          });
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
      tag = { id } as LibraryTag;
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
  for (const item of [
    ...(data.tracks || []),
    ...(data.versions || []),
    ...data.videos,
  ])
    item.tagIds = [
      ...new Set(
        (item.tagIds || []).map((id) => {
          const seen = new Set();
          while (redirects.has(id) && !seen.has(id)) {
            seen.add(id);
            id = redirects.get(id)!;
          }
          return id;
        }),
      ),
    ];
}
