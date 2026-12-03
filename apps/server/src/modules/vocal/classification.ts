import { readFileSync } from "node:fs";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import type { LibraryData, LibraryVideo } from "@/modules/library/model.js";
import { resourceUnavailable } from "@/modules/library/availability.js";
import type { VocalItem, VocalPolicy, VocalResult } from "./model.js";

// 运行时加载的 PANNs 人声判定阈值策略
export const vocalPolicy = JSON.parse(
  readFileSync(resolveRuntimePaths().vocalPolicy, "utf8"),
) as VocalPolicy;

/**
 * 依据 PANNs 输出的 mean（非静音段平均歌声分）与 coverage（达标时长占比）判定人声类别
 * @param mean 非静音片段的平均歌声分
 * @param coverage 达到歌声判定线的时长占比
 * @returns 判定结果：`"on"`（有人声）、`"off"`（纯伴奏）或 `"review"`（待人工确认）
 */
export function classifyVocal(mean: unknown, coverage: unknown) {
  // mean 缺失或非有限数值时无法自动定性，直接转人工确认
  if (typeof mean !== "number" || !Number.isFinite(mean)) return "review";
  if (mean <= vocalPolicy.offThreshold) return "off";
  if (mean >= vocalPolicy.onThreshold) return "on";
  // 处于灰区（offThreshold < mean < onThreshold）时，仅当 mean 与 coverage 同时越过补判线才判 on
  if (
    mean >= vocalPolicy.reviewOnMeanThreshold &&
    typeof coverage === "number" &&
    Number.isFinite(coverage) &&
    coverage > vocalPolicy.reviewOnCoverageThreshold
  )
    return "on";
  return "review";
}

/**
 * 判断曲库视频当前是否允许接受人声自动标注
 * @param video 曲库中的视频对象
 * @param item 可选的任务条目（重新标注模式下用于核对提交时的标签快照）
 * @returns 满足条件时返回 true（同时收窄 video 类型）
 */
export function vocalEligible(
  video: LibraryVideo | undefined,
  item?: VocalItem,
): video is LibraryVideo {
  // 重标模式：只要求视频仍可用且标签集与提交时完全一致，防止覆盖期间人工修改
  if (item?.relabel)
    return (
      !!video &&
      !resourceUnavailable(video) &&
      JSON.stringify([...(video.tagIds || [])].sort()) ===
        JSON.stringify(item.expectedTags)
    );
  // 首次检测模式：视频可用、带有未标注标记，且尚未标过 on/off
  return (
    !!video &&
    !resourceUnavailable(video) &&
    (video.tagIds || []).includes("vocal-unmarked") &&
    !(video.tagIds || []).some((id) => ["on", "off"].includes(id))
  );
}

/**
 * 校验并规范化 Bilibili 视频链接，仅保留标准 BV 路径与合法分 P 参数
 * @param value 原始视频链接字符串
 * @returns 规范化后的 `https://www.bilibili.com/video/BV.../(?p=N)` 链接；非法链接返回 null
 */
export function canonicalVocalUrl(value: string) {
  try {
    const url = new URL(value);
    if (
      !["www.bilibili.com", "bilibili.com"].includes(url.hostname) ||
      !/^\/video\/BV[0-9a-zA-Z]+\/?$/.test(url.pathname)
    )
      return null;
    const part = url.searchParams.get("p");
    if (part !== null && !/^[1-9][0-9]{0,4}$/.test(part)) return null;
    return (
      "https://www.bilibili.com" +
      url.pathname.replace(/\/?$/, "/") +
      (part ? "?p=" + part : "")
    );
  } catch {
    return null;
  }
}

/**
 * 将单条音频的检测结果写入曲库快照，仅替换人声类标签并保留其他标签
 * @param data 待修改的曲库快照对象
 * @param item 对应的人声检测任务条目
 * @param result 模型推理结果
 * @returns 写入结局（`skipped` / `labeled` / `review`）及对应判定标签
 */
export function applyVocalResult(
  data: LibraryData,
  item: VocalItem,
  result: VocalResult,
) {
  const video = data.videos.find((v) => v.id === item.videoId);
  // 提交后若视频被改链、失效或人工改过标签，跳过写回避免污染
  if (!vocalEligible(video, item) || video.url !== item.url)
    return { outcome: "skipped" };
  const label = classifyVocal(result.mean, result.coverage);
  const marker = "vocal-pending-confirmation";
  video.tagIds = video.tagIds.filter(
    (id) => !["on", "off", "vocal-unmarked", marker].includes(id),
  );
  const id = label === "review" ? marker : label;
  const name = { review: "Vocal待确认", on: "On Vocal", off: "Off Vocal" }[
    label
  ];
  video.tagIds.push(id);
  // 曲库标签字典缺少该人声标签定义时自动补齐
  if (!data.tags.some((tag) => tag.id === id))
    data.tags.push({ id, name, scope: "video", category: "人声" });
  return { outcome: label === "review" ? "review" : "labeled", label };
}

/**
 * 检查标题或简介文本是否提及带和声版本（带和声伴奏易干扰模型，需要转人工核对）
 * @param text 待检测的标题或简介文本
 * @returns 提及和声时返回 true
 */
export function harmony(text: unknown) {
  // 先剔除「无和声」「コーラスなし」「no chorus」等明确否定表述，避免误伤纯伴奏
  return /和[声聲]|ハモリ|コーラス|backing\s+vocals?|with\s+(?:chorus|harmon(?:y|ies))/i.test(
    String(text).replace(
      /(?:无|無|没有|不带|不含)[和聲声]+|(?:ハモリ|コーラス)(?:なし|無し|無)|(?:no|without)\s+(?:backing\s+vocals?|chorus|harmony)/gi,
      "",
    ),
  );
}

/**
 * 判断音频时长是否超出正常单曲范围（空值、短于 10 秒或长于 12 分钟），需要人工核对
 * @param duration 视频时长（秒）
 * @returns 时长异常时返回 true
 */
export function needsReviewDuration(duration: unknown) {
  return !Number(duration) || Number(duration) > 720 || Number(duration) < 10;
}
