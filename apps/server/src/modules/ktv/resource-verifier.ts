import type { BilibiliClient, BilibiliFailure } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";

// 构造带 KTV 资源校验错误码的异常对象（默认 409）
const fail = (message: string, code: string, status = 409) =>
  Object.assign(new Error(message), { status, code });

/**
 * 创建 B 站视频资源校验函数，在发单前核查视频可播放状态与指定分 P 的有效性
 * @param videoDetails 视频详情读取，默认用全站共用的 B 站客户端
 * @returns 接收视频链接并校验可用性的异步函数
 */
export function createKtvResourceVerifier(
  videoDetails: BilibiliClient["videoDetails"] = (id, options) =>
    bilibili.videoDetails(id, options),
) {
  return async (link: string) => {
    const parsed = new URL(link);
    const id = parsed.pathname.match(/\/video\/(BV[a-zA-Z0-9]{10}|av\d+)/)?.[1];
    if (!id) throw fail("资源链接无效，未加入房间", "KTV_RESOURCE_INVALID");
    let data;
    try {
      // 用户在等发单：共用全站访客会话，但不排进按路径限速。
      data = await videoDetails(id, {
        allowUnavailable: true,
        limited: false,
        timeoutMs: 10000,
        signal: AbortSignal.timeout(25000),
      });
    } catch (cause) {
      const error = cause as BilibiliFailure;
      throw Object.assign(
        fail(
          error.searchRejected
            ? "B 站请求暂时受限，无法确认资源有效性，请稍后重试，未加入房间"
            : "暂时无法确认资源有效性，请稍后重试，未加入房间",
          "KTV_RESOURCE_UNVERIFIED",
          502,
        ),
        {
          upstreamCode: error.upstreamCode,
          httpStatus: error.httpStatus,
          stage: error.stage,
        },
      );
    }
    // 明确失效错误码（下架、不存在、稿件不可见）判为 KTV_RESOURCE_INVALID
    if ([-404, 62002, 62004, 62012].includes(data.code))
      throw fail(
        "B 站资源已失效或不可访问，未加入房间",
        "KTV_RESOURCE_INVALID",
      );
    // 非明确失效的其他异常响应判为暂时无法核验（KTV_RESOURCE_UNVERIFIED）
    if (data.code !== 0 || !data.data)
      throw fail(
        "B 站暂时无法确认资源有效性，请稍后重试，未加入房间",
        "KTV_RESOURCE_UNVERIFIED",
        502,
      );
    if (typeof data.data.state === "number" && data.data.state !== 0)
      throw fail("B 站资源当前不可播放，未加入房间", "KTV_RESOURCE_INVALID");
    const pages = data.data.pages;
    if (!Array.isArray(pages) || !pages.length)
      throw fail(
        "无法确认视频分 P，请稍后重试，未加入房间",
        "KTV_RESOURCE_UNVERIFIED",
        502,
      );
    // 核对目标分 P 是否存在且具备有效 cid
    const page = Number(parsed.searchParams.get("p") || 1);
    if (
      !pages.some((item) => Number(item.page) === page && Number(item.cid) > 0)
    )
      throw fail(
        "所选视频分 P 不存在或已失效，未加入房间",
        "KTV_RESOURCE_INVALID",
      );
  };
}
