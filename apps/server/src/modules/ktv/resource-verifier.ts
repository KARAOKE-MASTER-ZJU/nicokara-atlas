import { createVideoReader } from "@atlas/bilibili";
import type { BilibiliFailure } from "@atlas/bilibili";
const fail = (message: string, code: string, status = 409) =>
  Object.assign(new Error(message), { status, code });
export function createKtvResourceVerifier(fetcher = fetch) {
  return async (link: string) => {
    const parsed = new URL(link);
    const id = parsed.pathname.match(/\/video\/(BV[a-zA-Z0-9]{10}|av\d+)/)?.[1];
    if (!id) throw fail("资源链接无效，未加入房间", "KTV_RESOURCE_INVALID");
    let data;
    try {
      // Use the same visitor session and signed fallback as resource scans.
      // The ordinary endpoint returns HTTP 412 for healthy videos from ECS.
      data = await createVideoReader({
        fetcher,
        timeoutMs: 10000,
        signal: AbortSignal.timeout(25000),
      }).details(id, { allowUnavailable: true });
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
    if ([-404, 62002, 62004, 62012].includes(data.code))
      throw fail(
        "B 站资源已失效或不可访问，未加入房间",
        "KTV_RESOURCE_INVALID",
      );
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
