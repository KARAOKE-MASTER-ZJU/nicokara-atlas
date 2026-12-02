import { applyVideoWeight, createVideoReader } from "@atlas/bilibili";
import type { Admission, SearchAdmission } from "@atlas/bilibili";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";
import type { LibraryData, LibraryVideo } from "../../modules/library/model.js";
import type {
  AvailableInspection,
  CheckItem,
  CheckTarget,
  InspectedPage,
  Inspection,
} from "./model.js";
import {
  enforceResourceStatus,
  unavailableTag,
} from "../../modules/library/availability.js";

export function checkIdentity(value: string) {
  try {
    const url = new URL(value),
      id = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1];
    const part = url.searchParams.get("p") || "1";
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["www.bilibili.com", "bilibili.com"].includes(url.hostname) ||
      !id ||
      !/^[1-9]\d{0,4}$/.test(part)
    )
      return null;
    return { key: id, page: Number(part) };
  } catch {
    return null;
  }
}
export async function inspectVideo(
  key: string,
  {
    fetchImpl = fetch,
    signal,
    policy,
    concurrency = 1,
  }: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    policy?: SearchAdmission;
    concurrency?: number;
  } = {},
): Promise<Inspection> {
  if (!/^(BV[a-zA-Z0-9]{10}|av\d+)$/.test(key)) throw Error("视频编号无效");
  const run: Admission = (operation) =>
    !policy
      ? operation()
      : concurrency > 1 && policy.runConcurrent
        ? policy.runConcurrent(operation, signal, {
            maxConcurrency: concurrency,
          })
        : policy.run(operation, signal);
  const body = await createVideoReader({
    fetcher: fetchImpl,
    signal,
    run,
    timeoutMs: 10000,
  }).details(key, { allowUnavailable: true });
  if (body.code === 62012)
    return {
      available: false,
      reason: "UP 主设置为仅自己可见",
      reasonCode: "owner_only",
      code: body.code,
    };
  if ([-404, 62002, 62004].includes(body.code))
    return {
      available: false,
      reason: "视频已删除或不可访问",
      code: body.code,
    };
  if (body.code !== 0 || !body.data) throw Error("无法确认资源状态");
  const data = body.data;
  if (typeof data.state === "number" && data.state !== 0)
    return { available: false, reason: "视频当前不可访问", code: data.state };
  if (
    !Array.isArray(data.pages) ||
    !data.pages.length ||
    data.pages.some(
      (p) =>
        !Number.isInteger(p.page) ||
        !Number.isFinite(Number(p.cid)) ||
        Number(p.cid) <= 0,
    )
  )
    throw Error("视频分 P 信息不完整");
  const favorites = Number(data.stat?.favorite),
    publishedDate = Number(data.pubdate);
  if (
    data.stat?.favorite == null ||
    !Number.isFinite(favorites) ||
    favorites < 0 ||
    !Number.isFinite(publishedDate) ||
    publishedDate <= 0
  )
    throw Error("视频评分数据不完整，请稍后重试");
  const weighted = applyVideoWeight({
    favorites,
    publishedDate,
    play: Number(data.stat?.view) || 0,
    parts: data.pages,
  });
  return {
    available: true,
    title:
      typeof data.title === "string" && data.title.trim()
        ? data.title
        : undefined,
    pages: data.pages.map((p) => ({
      page: p.page,
      cid: String(p.cid),
      part: typeof p.part === "string" ? p.part : undefined,
      duration: p.duration,
    })),
    weighted,
  };
}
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
  const version = data.versions.find((v) => v.id === video.songVersionId),
    track = data.tracks.find((t) => t.id === version?.trackId);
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
export function applyResourceInspection(
  data: LibraryData,
  item: CheckItem,
  result: Inspection,
  checkedAt = new Date().toISOString(),
  { byId = new Map(data.videos.map((v) => [v.id, v])), enforce = true } = {},
) {
  let checked = 0,
    unavailable = 0,
    skipped = 0;
  for (const target of item.resources) {
    const video = byId.get(target.videoId);
    if (!video || video.url !== target.url) {
      skipped++;
      continue;
    }
    // CID follows the same audio when an uploader reorders On/Off Vocal pages.
    // If that CID was replaced, inspect the current page and discard old labels.
    const oldCid = video.resourceCheck?.cid;
    const page =
      result.available &&
      ((oldCid && result.pages.find((p) => String(p.cid) === String(oldCid))) ||
        result.pages.find((p) => p.page === target.page));
    const available = !!page;
    const unavailableAt =
      video.resourceCheck?.unavailableAt ||
      (video.resourceCheck?.status === "unavailable"
        ? video.resourceCheck.checkedAt
        : null);
    video.tagIds = video.tagIds.filter((id) => id !== unavailableTag);
    if (available) {
      refreshResourceTitle(
        data,
        video,
        result as AvailableInspection,
        page,
        target,
      );
      if (page.page !== target.page) {
        const url = new URL(video.url);
        url.searchParams.set("p", String(page.page));
        video.url = url.href;
      }
    }
    video.available = available;
    video.resourceCheck = {
      checkedAt,
      status: available ? "available" : "unavailable",
      reason: available
        ? ""
        : result.available
          ? "所选分 P 不存在"
          : result.reason,
    };
    if (!result.available) {
      if (result.reasonCode) video.resourceCheck.reasonCode = result.reasonCode;
      if (Number.isInteger(result.code))
        video.resourceCheck.upstreamCode = result.code;
    }
    if (available) {
      checked++;
      video.resourceCheck.cid = page.cid;
      if (result.available && result.weighted) {
        video.priority = result.weighted.videoWeight;
        video.weightMetadata = result.weighted.weightMetadata;
      }
    } else {
      unavailable++;
      video.tagIds.push(unavailableTag);
      video.resourceCheck.unavailableAt = unavailableAt || checkedAt;
    }
  }
  if (unavailable && !data.tags.some((t) => t.id === unavailableTag))
    data.tags.push({
      id: unavailableTag,
      name: "资源不可用",
      scope: "video",
      category: "资源状态",
    });
  if (enforce) enforceResourceStatus(data, checkedAt);
  return { checked, unavailable, skipped };
}
