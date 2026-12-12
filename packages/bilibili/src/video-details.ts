import type { VideoDetailsOptions, VideoResponse } from "./model.js";
import type { BilibiliGateway } from "./gateway.js";

const detailsUrl = "https://api.bilibili.com/x/web-interface/wbi/view";

/**
 * 读取视频详情。allowUnavailable 时，下架、不存在和仅 UP 主可见按正常响应返回业务码。
 */
export function readVideoDetails(
  gateway: BilibiliGateway,
  id: string,
  {
    allowUnavailable = false,
    signal,
    limited,
    timeoutMs,
  }: VideoDetailsOptions = {},
) {
  const key = /^av/i.test(id) ? "aid" : "bvid";
  return gateway.get<VideoResponse>(detailsUrl, {
    label: "视频详情",
    signal,
    limited,
    timeoutMs,
    sign: { [key]: key === "aid" ? id.slice(2) : id },
    allowedCodes: allowUnavailable ? [62012, -404, 62002, 62004] : [],
  });
}
