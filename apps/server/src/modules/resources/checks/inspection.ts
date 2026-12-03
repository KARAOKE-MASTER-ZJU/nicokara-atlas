import type { LibraryData, LibraryVideo } from "@/modules/library/model.js";
import {
  enforceResourceStatus,
  unavailableTag,
} from "@/modules/library/availability.js";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";
import type {
  AvailableInspection,
  CheckItem,
  CheckTarget,
  InspectedPage,
  Inspection,
} from "./model.js";

const vocalTags = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];

function refreshResourceTitle(
  data: LibraryData,
  video: LibraryVideo,
  result: AvailableInspection,
  page: InspectedPage,
  target: CheckTarget,
) {
  if (!result.title || typeof page.part !== "string") return;
  const split = String(video.title || "").lastIndexOf(" / ");
  const previousTitle =
    video.sourceTitle ??
    (split < 0 ? video.title : video.title.slice(0, split));
  // Empty legacy part metadata is unknown, not an old title. Only a stored
  // nonempty part (or an actual composite display title) can establish a change.
  const compositePart =
    split >= 0 &&
    (!video.sourceTitle || video.title.startsWith(video.sourceTitle + " / "))
      ? video.title.slice(split + 3)
      : undefined;
  const previousPart = video.sourcePartTitle?.trim()
    ? video.sourcePartTitle
    : compositePart?.trim()
      ? compositePart
      : undefined;
  const changed =
    previousTitle !== result.title ||
    (previousPart !== undefined && previousPart !== page.part) ||
    target.page !== page.page ||
    (video.resourceCheck?.cid &&
      String(video.resourceCheck.cid) !== String(page.cid));
  video.sourceTitle = result.title;
  video.sourcePartTitle = page.part;
  if (!changed) return;
  video.title =
    result.title +
    (result.pages.length > 1 ? ` / ${page.part || "P" + page.page}` : "");
  const version = data.versions.find((v) => v.id === video.songVersionId);
  const track = data.tracks.find((t) => t.id === version?.trackId);
  const labels = inferVideoTags(
    result.title,
    page.part,
    video.url,
    track ? [track.title, ...(track.aliases || [])] : [],
  );
  video.tagIds = video.tagIds.filter((id) => !vocalTags.includes(id));
  video.tagIds.push(...(labels.length ? labels : ["vocal-unmarked"]));
  for (const id of video.tagIds.filter((id) => vocalTags.includes(id)))
    if (!data.tags.some((tag) => tag.id === id))
      data.tags.push({
        id,
        name: (
          {
            on: "On Vocal",
            off: "Off Vocal",
            "vocal-unmarked": "未标注Vocal",
          } as Record<string, string>
        )[id],
        scope: "video",
        category: "人声",
      });
}

/** 把一次视频查询的结果应用到曲库里关联的各个分 P，更新可用状态，并分别统计已检查、失效和跳过的条数。 */
export function applyResourceInspection(
  data: LibraryData,
  item: CheckItem,
  result: Inspection,
  checkedAt = new Date().toISOString(),
  {
    byId = new Map(data.videos.map((video) => [video.id, video])),
    enforce = true,
  } = {},
) {
  let checked = 0;
  let unavailable = 0;
  let skipped = 0;
  for (const target of item.resources) {
    const video = byId.get(target.videoId);
    if (!video || video.url !== target.url) {
      skipped++;
      continue;
    }
    video.tagIds = video.tagIds.filter((id) => id !== unavailableTag);
    const page =
      result.available &&
      matchingPage(target, result, video.resourceCheck?.cid);
    if (result.available && page) {
      recordAvailable(data, video, target, result, page, checkedAt);
      checked++;
    } else {
      recordUnavailable(video, result, checkedAt);
      unavailable++;
    }
  }
  if (unavailable && !data.tags.some((tag) => tag.id === unavailableTag))
    data.tags.push({
      id: unavailableTag,
      name: "资源不可用",
      scope: "video",
      category: "资源状态",
    });
  if (enforce) enforceResourceStatus(data, checkedAt);
  return { checked, unavailable, skipped };
}

function recordUnavailable(
  video: LibraryVideo,
  result: Inspection,
  checkedAt: string,
) {
  const previous = video.resourceCheck;
  const unavailableAt =
    previous?.unavailableAt ||
    (previous?.status === "unavailable" ? previous.checkedAt : null);
  video.available = false;
  video.tagIds.push(unavailableTag);
  video.resourceCheck = {
    checkedAt,
    status: "unavailable",
    reason: result.available ? "所选分 P 不存在" : result.reason,
    unavailableAt: unavailableAt || checkedAt,
  };
  if (!result.available && result.reasonCode)
    video.resourceCheck.reasonCode = result.reasonCode;
  if (!result.available && Number.isInteger(result.code))
    video.resourceCheck.upstreamCode = result.code;
}

function recordAvailable(
  data: LibraryData,
  video: LibraryVideo,
  target: CheckTarget,
  result: AvailableInspection,
  page: InspectedPage,
  checkedAt: string,
) {
  refreshResourceTitle(data, video, result, page, target);
  if (page.page !== target.page) {
    const url = new URL(video.url);
    url.searchParams.set("p", String(page.page));
    video.url = url.href;
  }
  video.available = true;
  video.resourceCheck = {
    checkedAt,
    status: "available",
    reason: "",
    cid: page.cid,
  };
  if (result.weighted) {
    video.priority = result.weighted.videoWeight;
    video.weightMetadata = result.weighted.weightMetadata;
  }
}

/** 优先按 CID 找回原来的分 P，即使 UP 主调整页序也能找到同一段视频。缺少旧 CID 或找不到对应分 P 时，才按原页码匹配。 */
function matchingPage(
  target: CheckTarget,
  result: AvailableInspection,
  cid?: string | number,
) {
  return (
    (cid && result.pages.find((page) => String(page.cid) === String(cid))) ||
    result.pages.find((page) => page.page === target.page)
  );
}
