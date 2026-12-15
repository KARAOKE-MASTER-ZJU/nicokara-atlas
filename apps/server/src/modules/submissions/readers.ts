import { isBilibiliRejection } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
import type { SubmissionReaders } from "./service.js";

const upstreamFailure = (body: { message?: string; code?: string }) =>
  Object.assign(new Error(body.message || "B 站请求失败，请稍后重试"), {
    status: 502,
    code: body.code,
  });

/** 分 P 缺少有效 cid 或同一个 cid 出现两次时，无法据此确认资源的位置和去留。 */
function hasUniqueCids(parts: readonly { cid?: number }[]) {
  const cids = parts.map((part) => part.cid);
  return (
    cids.every(
      (cid) => typeof cid === "number" && Number.isSafeInteger(cid) && cid > 0,
    ) && new Set(cids).size === cids.length
  );
}

/** 线上使用的 B 站读取：走共享限速与缓存 */
export const bilibiliReaders: SubmissionReaders = {
  sourceTitle: (kind, input, signal) =>
    bilibili.readSourceTitle(kind, input, signal),
  async video(id, signal) {
    const result = await bilibili.readCollection({
      url: "https://www.bilibili.com/video/" + id + "/",
      signal,
    });
    if (result.status !== 200 || !result.body.item)
      throw upstreamFailure(result.body);
    if (!hasUniqueCids(result.body.item.parts))
      throw upstreamFailure({
        message: "分 P 目录缺少有效 cid 或有重复，请稍后重试",
        code: "VIDEO_METADATA_INCOMPLETE",
      });
    return result.body.item;
  },
  async collection(query) {
    const { items, anchor } = await bilibili.readSeasonCollection(query);
    return items?.length
      ? { items, page: 1, total: items.length, finished: true, anchor }
      : { page: 1, total: null, finished: false };
  },
  async availability(bvid, signal) {
    let body;
    try {
      body = await bilibili.videoDetails(bvid, {
        allowUnavailable: true,
        signal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      return { status: isBilibiliRejection(error) ? "limited" : "unknown" };
    }
    // 下架、不存在、仅 UP 主自己可见
    if ([-404, 62002, 62004, 62012].includes(body.code))
      return {
        status: "gone",
        reason: body.code === 62012 ? "仅 UP 主自己可见" : "视频已失效",
      };
    if (body.code !== 0 || !body.data) return { status: "unknown" };
    if (typeof body.data.state === "number" && body.data.state !== 0)
      return { status: "gone", reason: "视频当前不可播放" };
    if (!Array.isArray(body.data.pages) || !body.data.pages.length)
      return { status: "unknown" };
    const pages = body.data.pages.map((part) => ({
      cid: Number(part?.cid),
      page: Number(part?.page),
    }));
    // 只有完整目录才能证明某个 cid 已经消失。
    const total = Number(body.data.videos);
    const positions = new Set(pages.map(({ page }) => page));
    if (
      (total > 0 && total !== pages.length) ||
      !pages.every((_, index) => positions.has(index + 1)) ||
      !hasUniqueCids(pages)
    )
      return { status: "unknown" };
    return { status: "ok", pages };
  },
  async source({ kind, input, page, after, signal }) {
    const result = await bilibili.readSourcePage({
      kind,
      input,
      page,
      after,
      signal,
    });
    if (result.status !== 200) throw upstreamFailure(result.body);
    return result.body;
  },
};
