import type {
  Admission,
  SearchAdmission,
  VideoResponse,
} from "@atlas/bilibili";
import { applyVideoWeight, createVideoReader } from "@atlas/bilibili";
import type { Inspection } from "./model.js";

/**
 * 通过 B 站视频详情接口检查单个稿件的可用性、分 P 目录与最新权重数据
 * @param key 视频编号（BV 号或 av 号）
 * @param options 可选的 fetch 实现、中止信号、限流准入策略与并发数
 * @returns 规范化的可用性检查结论
 */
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
  // 将限流准入策略包装后传给 reader，由 reader 针对每次实际网络请求（含回退）申请配额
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

/**
 * 解析 B 站视频详情接口响应，区分明确失效状态、可重试异常与可用分 P 清单
 * @param body B 站视频详情原始响应体
 * @returns 可用或不可用的检查结论；数据不完整或状态不明时抛出异常供计为失败
 */
function inspectionFromResponse(body: VideoResponse): Inspection {
  // 62012 为 UP 主设置仅自己可见，标记 reasonCode 为 owner_only 以便后续继续复查
  if (body.code === 62012)
    return {
      available: false,
      reason: "UP 主设置为仅自己可见",
      reasonCode: "owner_only",
      code: body.code,
    };
  // -404 / 62002 / 62004 为稿件已删除或不可访问
  if ([-404, 62002, 62004].includes(body.code))
    return {
      available: false,
      reason: "视频已删除或不可访问",
      code: body.code,
    };
  if (body.code !== 0 || !body.data) throw Error("无法确认资源状态");
  const data = body.data;
  // state 非 0 表示稿件处于锁稿、审核退回等不可访问状态
  if (typeof data.state === "number" && data.state !== 0)
    return { available: false, reason: "视频当前不可访问", code: data.state };
  // 校验分 P 页码与 CID 完整性，避免用残缺响应误判分 P 失效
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
  // 校验收藏数与发布时间，用于同步刷新视频权重评分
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
