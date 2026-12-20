import type {
  BilibiliError,
  BilibiliResult,
  CollectionQuery,
  CollectionResult,
  UpstreamEnvelope,
} from "./model.js";
import type { BilibiliGateway } from "./gateway.js";
import { applyVideoWeight } from "./video-weight.js";
import { readVideoDetails } from "./video-details.js";
import { jsonResult as response } from "./result.js";

/** 按各接口路径的限速读取视频详情、全部分 P 和视频标签。 */
export async function readCollection(
  { url: input, signal = new AbortController().signal }: CollectionQuery,
  gateway: BilibiliGateway,
): Promise<BilibiliResult<CollectionResult>> {
  let link;
  try {
    link = new URL(input || "");
  } catch {
    return response({ message: "请输入 Bilibili 视频链接" }, 400);
  }
  const id = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(
    link.pathname,
  )?.[1];
  if (
    !["https:", "http:"].includes(link.protocol) ||
    !/(^|\.)bilibili\.com$/i.test(link.hostname) ||
    !id
  )
    return response({ message: "请输入有效的 Bilibili 视频链接" }, 400);
  try {
    const key = /^av/i.test(id) ? "aid" : "bvid",
      params = { [key]: key === "aid" ? id.slice(2) : id };
    const result = await readVideoDetails(gateway, id, { signal });
    const data = result.data;
    if (
      !data?.pages?.length ||
      !data.pages.every((p, i) => Number(p.page) === i + 1) ||
      (Number(data.videos) > 0 && Number(data.videos) !== data.pages.length)
    )
      throw Object.assign(Error("视频分P目录不完整，请稍后重试"), {
        code: "VIDEO_METADATA_INCOMPLETE",
        stage: "视频分P目录",
        retryable: true,
      });
    if (
      !/^BV[0-9A-Za-z]{10}$/.test(data.bvid || "") ||
      (key === "bvid" && data.bvid!.toLowerCase() !== id.toLowerCase()) ||
      (key === "aid" && String(data.aid) !== params.aid) ||
      typeof data.title !== "string" ||
      !data.title.trim()
    )
      throw Object.assign(Error("视频详情标识或标题不完整，请稍后重试"), {
        code: "VIDEO_METADATA_INCOMPLETE",
        stage: "视频详情",
        retryable: true,
      });
    const { data: tags } = await gateway.get<
      UpstreamEnvelope<{ tag_name: string }[]>
    >(
      "https://api.bilibili.com/x/tag/archive/tags?bvid=" +
        encodeURIComponent(data.bvid!),
      { label: "视频标签", signal },
    );
    if (
      !Array.isArray(tags) ||
      tags.some((tag) => typeof tag?.tag_name !== "string")
    )
      throw Object.assign(Error("视频标签列表不完整，请稍后重试"), {
        code: "VIDEO_METADATA_INCOMPLETE",
        stage: "视频标签",
        retryable: true,
      });
    // 合集面板里这条视频的标题；有的投稿把曲名写在这里，视频标题却是别的
    const ugc = data.ugc_season;
    const episode = ugc?.sections
      ?.flatMap((section) => section.episodes ?? [])
      .find((item) => item.bvid === data.bvid);
    const season =
      ugc && typeof ugc.title === "string"
        ? { title: ugc.title.trim(), itemTitle: (episode?.title ?? "").trim() }
        : null;
    const play = Number(data.stat?.view) || 0,
      favorites = Number(data.stat?.favorite) || 0,
      publishedDate = Number(data.pubdate) || null;
    return response({
      item: applyVideoWeight({
        bvid: data.bvid!,
        title: data.title,
        metadataComplete: true,
        tags: tags.map((tag) => tag.tag_name),
        season,
        author: data.owner?.name || "",
        uploaderId: String(data.owner?.mid || ""),
        play,
        favorites,
        publishedDate,
        parts: data.pages.map((page) => ({
          page: page.page,
          cid: Number(page.cid) || undefined,
          part: page.part,
          duration: page.duration,
        })),
      }),
    });
  } catch (cause) {
    const error = cause as BilibiliError;
    signal.throwIfAborted();
    return response(
      {
        message: error.message || "视频详情读取失败",
        code: error.code || "BILIBILI_UPSTREAM_ERROR",
        stage: error.stage || "视频详情",
        httpStatus: error.httpStatus,
        upstreamCode: error.upstreamCode,
        retryable: error.retryable !== false,
      },
      502,
    );
  }
}
