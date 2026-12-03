import type { LibraryData, LibraryVideo } from "./model.js";

// 资源不可用状态标签 ID
export const unavailableTag = "resource-unavailable";
// 人声/伴奏状态标签 ID，资源标记不可用时需一并清除
export const vocalTagIds = [
  "on",
  "off",
  "vocal-unmarked",
  "vocal-pending-confirmation",
];

/**
 * 判断视频资源是否已被标记为不可用
 * @param video 视频资源条目
 * @returns 是否不可用
 */
export function resourceUnavailable(video: LibraryVideo) {
  return (
    video.available === false ||
    video.resourceCheck?.status === "unavailable" ||
    (video.tagIds || []).includes(unavailableTag)
  );
}

/**
 * 统一同步所有不可用视频的状态字段、标签和检测时间，并确保"资源不可用"标签定义存在
 * @param data 曲库数据对象（原地修改）
 * @param detectedAt 默认的不可用发现时间（ISO 字符串）
 * @returns 本次标记为不可用的视频数量
 */
export function enforceResourceStatus(
  data: LibraryData,
  detectedAt = new Date().toISOString(),
) {
  let count = 0;
  for (const video of data.videos) {
    if (!resourceUnavailable(video)) continue;
    count++;
    video.available = false;
    // 移除人声状态标签并补上 resource-unavailable 标签
    video.tagIds = [
      ...new Set([
        ...(video.tagIds || []).filter((id) => !vocalTagIds.includes(id)),
        unavailableTag,
      ]),
    ];
    video.resourceCheck = {
      ...video.resourceCheck,
      status: "unavailable",
      unavailableAt:
        video.resourceCheck?.unavailableAt ||
        video.resourceCheck?.checkedAt ||
        detectedAt,
    };
  }
  // 存在不可用视频时确保标签表中有规范的"资源不可用"定义
  if (count) {
    let tag = data.tags.find((item) => item.id === unavailableTag);
    if (!tag) {
      tag = { id: unavailableTag, name: "资源不可用", scope: "video" };
      data.tags.push(tag);
    }
    Object.assign(tag, {
      name: "资源不可用",
      scope: "video",
      category: "资源状态",
    });
  }
  return count;
}
