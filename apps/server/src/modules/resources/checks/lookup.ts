import type {
  Admission,
  SearchAdmission,
  VideoResponse,
} from "@atlas/bilibili";
import { applyVideoWeight, createVideoReader } from "@atlas/bilibili";
import type { Inspection } from "./model.js";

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
  const run: Admission = (operation) => {
    if (!policy) return operation();
    if (concurrency > 1 && policy.runConcurrent)
      return policy.runConcurrent(operation, signal, {
        maxConcurrency: concurrency,
      });
    return policy.run(operation, signal);
  };
  const reader = createVideoReader({
    fetcher: fetchImpl,
    signal,
    run,
    timeoutMs: 10000,
  });
  return inspectionFromResponse(
    await reader.details(key, { allowUnavailable: true }),
  );
}

function inspectionFromResponse(body: VideoResponse): Inspection {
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
  const pages = data.pages;
  if (
    !Array.isArray(pages) ||
    !pages.length ||
    pages.some(
      (page) =>
        !Number.isInteger(page.page) ||
        !Number.isFinite(Number(page.cid)) ||
        Number(page.cid) <= 0,
    )
  )
    throw Error("视频分 P 信息不完整");
  const favorites = Number(data.stat?.favorite);
  const publishedDate = Number(data.pubdate);
  if (
    data.stat?.favorite == null ||
    !Number.isFinite(favorites) ||
    favorites < 0 ||
    !Number.isFinite(publishedDate) ||
    publishedDate <= 0
  )
    throw Error("视频评分数据不完整，请稍后重试");
  return {
    available: true,
    title:
      typeof data.title === "string" && data.title.trim()
        ? data.title
        : undefined,
    pages: pages.map((page) => ({
      page: page.page,
      cid: String(page.cid),
      part: typeof page.part === "string" ? page.part : undefined,
      duration: page.duration,
    })),
    weighted: applyVideoWeight({
      favorites,
      publishedDate,
      play: Number(data.stat?.view) || 0,
      parts: pages,
    }),
  };
}
