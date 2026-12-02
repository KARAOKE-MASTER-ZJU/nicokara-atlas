import { readFileSync } from "node:fs";
import { resolveRuntimePaths } from "../../runtime-paths.js";
import type { LibraryData, LibraryVideo } from "../../modules/library/model.js";
import { resourceUnavailable } from "../../modules/library/availability.js";
import type { VocalItem, VocalPolicy, VocalResult } from "./model.js";

export const vocalPolicy = JSON.parse(
  readFileSync(resolveRuntimePaths().vocalPolicy, "utf8"),
) as VocalPolicy;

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
  video.tagIds.push(...(label === "review" ? [marker] : [label]));
  for (const id of video.tagIds.filter((id) =>
    [marker, "on", "off", "vocal-unmarked"].includes(id),
  ))
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name: (
          {
            [marker]: "Vocal待确认",
            on: "On Vocal",
            off: "Off Vocal",
            "vocal-unmarked": "未标注Vocal",
          } as Record<string, string>
        )[id],
        scope: "video",
        category: "人声",
      });
  return { outcome: label === "review" ? "review" : "labeled", label };
}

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
