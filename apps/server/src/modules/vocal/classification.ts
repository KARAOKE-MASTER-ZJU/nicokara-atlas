import { readFileSync } from "node:fs";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import type { LibraryData, LibraryVideo } from "@/modules/library/model.js";
import { resourceUnavailable } from "@/modules/library/availability.js";
import type { VocalItem, VocalPolicy, VocalResult } from "./model.js";

export const vocalPolicy = JSON.parse(
  readFileSync(resolveRuntimePaths().vocalPolicy, "utf8"),
) as VocalPolicy;

/**
 * 根据歌声检测结果返回 on、off 或待人工确认的 review。mean 是非静音片段的平均歌声分，coverage 是其中达到歌声判定线的时长占比。
 * 平均分落在两条阈值之间时，只有分数和覆盖率同时达到补判要求才判 on。平均分无效时也留待确认。
 */
export function classifyVocal(mean: unknown, coverage: unknown) {
  if (typeof mean !== "number" || !Number.isFinite(mean)) return "review";
  if (mean <= vocalPolicy.offThreshold) return "off";
  if (mean >= vocalPolicy.onThreshold) return "on";
  if (
    mean >= vocalPolicy.reviewOnMeanThreshold &&
    typeof coverage === "number" &&
    Number.isFinite(coverage) &&
    coverage > vocalPolicy.reviewOnCoverageThreshold
  )
    return "on";
  return "review";
}
/** 判断这条资源能否接受自动标注。初次检测选可用且未标注的视频，重新标注还要核对标签是否与提交时一致。 */
export function vocalEligible(
  video: LibraryVideo | undefined,
  item?: VocalItem,
): video is LibraryVideo {
  if (item?.relabel)
    return (
      !!video &&
      !resourceUnavailable(video) &&
      JSON.stringify([...(video.tagIds || [])].sort()) ===
        JSON.stringify(item.expectedTags)
    );
  return (
    !!video &&
    !resourceUnavailable(video) &&
    (video.tagIds || []).includes("vocal-unmarked") &&
    !(video.tagIds || []).some((id) => ["on", "off"].includes(id))
  );
}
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
/** 把检测结果写入曲库快照中的人声标签，保留其他类别的标签。任务提交后 URL 或标签已不符合条件时，返回跳过。 */
export function applyVocalResult(
  data: LibraryData,
  item: VocalItem,
  result: VocalResult,
) {
  const video = data.videos.find((v) => v.id === item.videoId);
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
  if (!data.tags.some((tag) => tag.id === id))
    data.tags.push({ id, name, scope: "video", category: "人声" });
  return { outcome: label === "review" ? "review" : "labeled", label };
}

/** 从标题等文字判断是否提到和声。先排除「无和声」「コーラスなし」等否定说法，以免纯伴奏被送去人工复核。 */
export function harmony(text: unknown) {
  return /和[声聲]|ハモリ|コーラス|backing\s+vocals?|with\s+(?:chorus|harmon(?:y|ies))/i.test(
    String(text).replace(
      /(?:无|無|没有|不带|不含)[和聲声]+|(?:ハモリ|コーラス)(?:なし|無し|無)|(?:no|without)\s+(?:backing\s+vocals?|chorus|harmony)/gi,
      "",
    ),
  );
}
export function needsReviewDuration(duration: unknown) {
  return !Number(duration) || Number(duration) > 720 || Number(duration) < 10;
}
