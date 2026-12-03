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

// 会在标题或分 P 发生实质变动时被重新推断的人声标签集合
const vocalTags = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];

/**
 * 对比视频最新标题、分 P 标题、页码与 CID，若发生变动则刷新展示标题并重算人声标签
 * @param data 当前曲库数据
 * @param video 待更新的曲库视频记录
 * @param result 上游返回的可用检查结果
 * @param page 匹配到的最新分 P 信息
 * @param target 本次检查目标的原页码信息
 */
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
  // 历史数据中空的 sourcePartTitle 视为未知而非旧标题；只有已保存的非空分 P 名或“主标题 / 分 P 名”复合标题才用于判定变化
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
  // 主标题、分 P 名、页码或 CID 任一发生变化时，重新生成标题与人声标签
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
  // 替换旧的人声标签，未推断出明确人声时回落为「未标注Vocal」，并补齐缺失的标签定义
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

/**
 * 将单个稿件的检查结果应用到曲库中关联的所有分 P 资源，并统计有效、失效与跳过条数
 * @param data 待修改的曲库数据
 * @param item 检查分组（同一 BV/av 下关联的曲库资源列表）
 * @param result 上游视频检查结果
 * @param checkedAt 检查完成时间戳（ISO 字符串）
 * @param options 可选的视频索引映射与是否立即同步曲目可用状态开关
 * @returns 已检查可用数、失效数与跳过数统计
 */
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
    // 并发编辑校核：若资源已被删除或 URL 已被手动修改，则跳过避免覆盖新链接状态
    if (!video || video.url !== target.url) {
      skipped++;
      continue;
    }
    video.tagIds = video.tagIds.filter((id) => id !== unavailableTag);
    // 优先按已存 CID 匹配分 P，未命中再回退到原页码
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

/**
 * 将曲库视频标记为不可用并保留首次失效时间及上游错误码
 * @param video 目标曲库视频记录
 * @param result 上游检查结果（稿件整体不可用或所选分 P 缺失）
 * @param checkedAt 本次检查时间戳
 */
function recordUnavailable(
  video: LibraryVideo,
  result: Inspection,
  checkedAt: string,
) {
  const previous = video.resourceCheck;
  // 若资源此前已处于不可用状态，沿用首次记录的 unavailableAt 避免每次复查重置失效时间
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

/**
 * 将曲库视频更新为可用状态，必要时同步页码变化、标题、CID 与最新权重评分
 * @param data 当前曲库数据
 * @param video 目标曲库视频记录
 * @param target 检查目标的原页码信息
 * @param result 上游返回的可用检查结果
 * @param page 匹配到的最新分 P 信息
 * @param checkedAt 本次检查时间戳
 */
function recordAvailable(
  data: LibraryData,
  video: LibraryVideo,
  target: CheckTarget,
  result: AvailableInspection,
  page: InspectedPage,
  checkedAt: string,
) {
  refreshResourceTitle(data, video, result, page, target);
  // 若通过 CID 发现 UP 主调整了分 P 顺序，自动修正资源链接中的 ?p= 参数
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

/**
 * 在视频分 P 列表中定位目标分 P：优先按 CID 追踪，缺失或未命中时回退到原页码
 * @param target 检查目标（含原页码）
 * @param result 上游返回的可用检查结果
 * @param cid 上次检查记录的旧 CID
 * @returns 匹配到的分 P 信息；均未命中时返回 undefined
 */
function matchingPage(
  target: CheckTarget,
  result: AvailableInspection,
  cid?: string | number,
) {
  // UP 主调整分 P 顺序时 CID 仍跟随原音频；若 CID 缺失或视频被替换，则按原页码复核
  return (
    (cid && result.pages.find((page) => String(page.cid) === String(cid))) ||
    result.pages.find((page) => page.page === target.page)
  );
}
