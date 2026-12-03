import { resourceUnavailable } from "@/modules/library/availability.js";
import type { LibraryVideo } from "@/modules/library/model.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import type { VocalItem, VocalJob } from "./model.js";

/** 从用户选中的视频生成任务条目，排除活跃任务中尚未处理的资源。重新标注时记下当前标签，供写回时核对。 */
export function pendingVocalItems(
  videos: LibraryVideo[],
  selected: ReadonlySet<string>,
  active: VocalJob[],
  relabel: boolean,
) {
  // 从 completed 的位置开始统计，已经处理过的视频允许再次检测。
  const occupied = new Set(
    active.flatMap((job) =>
      job.items.slice(job.completed || 0).map((item) => item.videoId),
    ),
  );
  const items: VocalItem[] = [];
  for (const video of videos) {
    if (!selected.has(video.id) || occupied.has(video.id)) continue;
    if (relabel ? resourceUnavailable(video) : !vocalEligible(video)) continue;
    if (!canonicalVocalUrl(video.url)) continue;
    const item: VocalItem = {
      videoId: video.id,
      title: video.title,
      url: video.url,
    };
    if (relabel) {
      item.relabel = true;
      item.expectedTags = [...(video.tagIds || [])].sort();
    }
    items.push(item);
  }
  return items;
}
