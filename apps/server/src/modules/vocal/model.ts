import type { Job } from "@/infra/jobs/model.js";

// 人声检测任务中的单个待处理视频条目
export interface VocalItem {
  videoId: string;
  title: string;
  url: string;
  // 为 true 表示重新标注已有标签的视频
  relabel?: boolean;
  // 重新标注时记录提交瞬间的排序后标签快照，写回前核对是否被人工改过
  expectedTags?: string[];
}

// 单条音频的模型推理结果或失败信息
export interface VocalResult {
  // 非静音片段的平均歌声概率分（PANNs mean）
  mean?: number | null;
  // 达到歌声判定线的非静音时长占比（PANNs coverage）
  coverage?: number;
  // 实际解码分析到的音频时长（秒）
  durationSeconds?: number;
  error?: string;
}

// vocal_jobs 表行结构
export interface VocalJob extends Job {
  items: VocalItem[];
  labeled: number;
  review_count: number;
  failed: number;
  skipped: number;
  // 当前处理阶段：等待可用内存 / 下载音频 / 模型推理
  current_phase: "memory-wait" | "download" | "inference" | null;
  // 当前游标条目已累计的连续异常中断尝试次数
  current_attempts: number;
  current_seconds: number;
  current_duration: number | null;
  updated_at: Date;
}

// 已下载或命中缓存的本地音频信息
export interface PreparedAudio {
  source: string;
  directory: string;
  duration: number;
  // 标题/简介含和声提示或时长异常时标记为直接转人工确认
  needsReview: boolean;
}

// 人声检测模型抽象接口（便于单测注入替身实现）
export interface VocalModel {
  readonly failure: unknown;
  infer(
    source: string,
    progress: (seconds: number) => void,
    signal: AbortSignal,
  ): Promise<VocalResult>;
  close(): void;
}

// PANNs 歌声判定阈值配置（从运行时策略 JSON 加载）
export interface VocalPolicy {
  offThreshold: number;
  onThreshold: number;
  reviewOnMeanThreshold: number;
  reviewOnCoverageThreshold: number;
}
