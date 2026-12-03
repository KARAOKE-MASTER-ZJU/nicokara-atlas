import { resourceUnavailable } from "@/modules/library/availability.js";
import type { LibraryVideo } from "@/modules/library/model.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import type { VocalItem, VocalJob } from "./model.js";

/**
 * 根据用户选中的视频 ID 过滤并构造待入队的人声检测条目列表
 * @param videos 曲库中的全部视频列表
 * @param selected 用户选中的视频 ID 集合
 * @param active 当前活跃（排队/运行/暂停）的任务列表，用于排除尚未处理的重复视频
 * @param relabel 是否为重新标注模式（开启时会记录当前标签快照用于写回前核对）
 * @returns 符合条件且未重复排队的任务条目数组
 */
export function pendingVocalItems(
  videos: LibraryVideo[],
  selected: ReadonlySet<string>,
  active: VocalJob[],
  relabel: boolean,
) {
  // 仅排除活跃任务中 completed 游标之后的未处理项，已处理完的视频允许重新提交检测
  const occupied = new Set(
    active.flatMap((job) =>
      job.items.slice(job.completed || 0).map((item) => item.videoId),
    ),
  );
  const items: VocalItem[] = [];
  for (const video of videos) {
    if (!selected.has(video.id) || occupied.has(video.id)) continue;
    // 重标模式只需视频可用，首次检测模式要求视频带未标注标记且无 on/off 标签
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
