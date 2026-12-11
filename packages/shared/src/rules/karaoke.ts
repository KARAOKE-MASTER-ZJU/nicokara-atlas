// 机器收录的资源像不像卡拉 OK 视频（docs/redesign.md §4）：不像的写成待确认，确认前不显示。
// 服务端收录时用它决定审核状态，网页审核页用它说明原因
import { matchedKaraokeKeywords } from "./search-rules.js";

// 正常的卡拉 OK 资源时长（秒）；过短（预告、片段）或过长（合集、直播回放）的先等人看
export const NORMAL_DURATION = { min: 20, max: 600 } as const;

export interface KaraokeEvidence {
  readonly title: string;
  readonly partTitle: string;
  // B 站视频标签
  readonly sourceTags: readonly string[];
  readonly durationSec: number | null;
}

export type KaraokeDoubt = "no-keyword" | "duration";

/**
 * 不像卡拉 OK 的理由；为空表示大概率是卡拉 OK
 * - no-keyword：标题、分 P 标题和 B 站标签里都没有卡拉 OK 关键词
 * - duration：时长不在正常范围
 * 关联到了歌不算数：AMV、翻唱的标题里一样有歌名和演唱者
 */
export function karaokeDoubts(video: KaraokeEvidence): KaraokeDoubt[] {
  const doubts: KaraokeDoubt[] = [];
  if (
    !matchedKaraokeKeywords(
      video.title,
      video.partTitle,
      ...(video.sourceTags ?? []),
    ).length
  )
    doubts.push("no-keyword");
  const seconds = video.durationSec;
  if (
    typeof seconds === "number" &&
    (seconds < NORMAL_DURATION.min || seconds > NORMAL_DURATION.max)
  )
    doubts.push("duration");
  return doubts;
}
