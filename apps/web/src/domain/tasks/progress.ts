import { activeTask } from "./model.ts";
import type {
  CheckJob,
  ResourceJob,
  TaskJob,
  TaskLane,
  VocalJob,
} from "./model.ts";

export interface ProgressCard {
  readonly job: TaskJob;
  readonly lane: TaskLane;
  readonly heading: string;
  readonly detail?: string;
  readonly notes: string;
  readonly max: number;
  readonly value: number;
  readonly metrics: readonly {
    readonly label: string;
    readonly value: number | string;
  }[];
  readonly retry?: readonly string[];
  readonly queue?: readonly ResourceJob[];
}

const metrics = (...pairs: [string, number | string][]) =>
  pairs.map(([label, value]) => ({ label, value }));

function time(seconds: number | undefined) {
  if (seconds === undefined) return "计算中";
  if (seconds <= 0) return "已完成";
  if (seconds < 60) return Math.ceil(seconds) + " 秒";
  if (seconds < 3600) return Math.ceil(seconds / 60) + " 分钟";
  return (
    Math.floor(seconds / 3600) +
    " 小时 " +
    Math.ceil((seconds % 3600) / 60) +
    " 分钟"
  );
}

export function resourceJobLabel(job: ResourceJob) {
  const names: Record<string, string> = {
    manual: "手动添加资源",
    video: "视频导入",
    uploader: "UP 主视频导入",
    season: "合集导入",
    series: "视频列表导入",
    favorite: "收藏夹导入",
  };
  return job.isImport ? (names[job.source.kind] ?? "资源导入") : "查找资源";
}
const eta = (job: TaskJob, label: string) =>
  label +
  time(job.estimatedSeconds) +
  (job.estimateProvisional ? " · 预估" : "");

export function presentResource(job: ResourceJob, now: number): ProgressCard {
  const live = activeTask(job),
    failed = job.status === "failed",
    missingSource =
      failed && job.failures.some((f) => f.code === "SOURCE_NOT_FOUND");
  const label = resourceJobLabel(job);
  const heading = missingSource
    ? label + " · 来源已失效"
    : failed
      ? label + "失败"
      : !live
        ? label + "已完成"
        : job.status === "paused"
          ? label + "已暂停"
          : job.status === "queued"
            ? "等待开始 · " + label
            : "正在执行 · " + label;
  let notes: string;
  if (failed)
    notes =
      (job.failures[0]?.message || "任务失败，请检查来源。") +
      (missingSource ? " 已停止自动重试，已导入资源保留。" : "");
  else if (job.status === "paused")
    notes = job.retryNotBefore
      ? "暂时无法读取，约 " +
        Math.max(0, Math.ceil((Date.parse(job.retryNotBefore) - now) / 60000)) +
        " 分钟后自动重试。"
      : "已暂停，可从当前进度继续。";
  else if (job.currentTitle)
    notes = (job.isImport ? "当前视频：" : "当前歌曲：") + job.currentTitle;
  else
    notes = live
      ? "已提交，等待开始。"
      : job.failures.length
        ? "已结束。可重试失败歌曲，刷新页面查看新增资源。"
        : "已完成。刷新页面查看新增资源。";
  if (live && !job.isImport)
    notes +=
      " · " + eta(job, job.status === "queued" ? "预计执行约 " : "预计剩余约 ");
  if (job.isImport) notes += " · 已跳过 " + job.skipped + " 个";
  const attr = job.attribution;
  if (attr)
    notes +=
      " · 重复 " +
      attr.duplicate +
      " · 未匹配 " +
      attr.noName +
      " · 待核对 " +
      attr.ambiguous +
      " · 读取失败 " +
      attr.metadataFailure;
  const cooldown = Math.ceil((job.cooldownUntil - now) / 1000);
  if (cooldown > 0) notes += " · 请求较多，约 " + time(cooldown) + "后继续";
  return {
    lane: "resource",
    job,
    heading,
    notes,
    max: job.total || job.completed + 1,
    value: job.completed,
    metrics: metrics(
      [
        job.isImport ? "已处理视频" : "已处理",
        job.completed + " / " + (job.total ?? "—"),
      ],
      ["新增资源", job.added],
      [
        job.isImport ? "待核对" : "有资源",
        job.isImport ? job.pending : (job.resourceCount ?? "—"),
      ],
      [failed ? "失败" : "待重试", job.failures.length],
    ),
    retry:
      !live && !job.isImport
        ? [...new Set(job.failures.map((item) => item.trackId).filter(Boolean))]
        : [],
    queue: job.queued,
  };
}

function checkResult(job: CheckJob) {
  const saved = job.checked + job.unavailable;
  if (job.status === "cancelled")
    return saved
      ? "检查已停止，已确认的结果已保存，其余资源未更新。"
      : "检查已停止，资源未更新。";
  if (job.failed)
    return saved
      ? "已保存 " +
          saved +
          " 个资源的检查结果；" +
          job.failed +
          " 个检查失败的资源未更新，请稍后重试。"
      : "本次未能确认资源状态，资源状态、标题和 Vocal 标签均未更新，请稍后重试。";
  return saved
    ? "已确认的检查结果已保存，刷新页面查看。"
    : "所有资源均已跳过，资源未更新。";
}

export function presentCheck(job: CheckJob): ProgressCard {
  const live = activeTask(job),
    value = job.checked + job.unavailable + job.failed + job.skipped,
    total = job.total ?? 0;
  const status = job.status;
  const heading =
    status === "completed"
      ? job.failed
        ? job.checked + job.unavailable
          ? "资源检查部分完成"
          : "资源检查未成功"
        : "资源检查完成"
      : status === "cancelled"
        ? "资源检查已停止"
        : status === "paused"
          ? "资源检查已暂停"
          : status === "queued"
            ? "资源检查 · 排队中"
            : "正在检查资源";
  return {
    lane: "check",
    job,
    heading,
    value,
    max: Math.max(1, total),
    detail:
      value +
      " / " +
      total +
      " 个资源" +
      (live
        ? " · " + eta(job, status === "queued" ? "预计执行约 " : "预计剩余约 ")
        : ""),
    notes:
      (live ? job.currentTitle || "关闭网页后仍会继续。" : checkResult(job)) +
      (job.lastError ? " · " + job.lastError : ""),
    metrics: metrics(
      ["可用", job.checked],
      ["不可用", job.unavailable],
      ["检查失败", job.failed],
      ["已跳过", job.skipped],
    ),
  };
}

export function presentVocal(job: VocalJob): ProgressCard {
  const live = activeTask(job),
    total = job.total ?? 0;
  const seconds = Math.min(job.duration, Math.max(0, job.seconds));
  const inference = job.phase === "inference" && job.duration > 0;
  const fraction = inference ? Math.min(0.95, seconds / job.duration) : 0;
  const status = job.status;
  const heading =
    status === "completed"
      ? "标注完成"
      : status === "cancelled"
        ? "已停止"
        : job.phase === "memory-wait"
          ? "等待空闲时开始"
          : status === "paused"
            ? "已暂停"
            : status === "queued"
              ? "排队中"
              : "正在标注 Vocal";
  const phase =
    job.phase === "download"
      ? "正在下载音频"
      : job.phase === "inference"
        ? "正在检测人声" +
          (live && inference
            ? " · 已检测 " +
              Math.floor(seconds) +
              " / " +
              Math.ceil(job.duration) +
              " 秒"
            : "")
        : "";
  const notes = job.currentTitle
    ? (phase ? phase + "：" : "") + job.currentTitle
    : live
      ? "关闭网页后仍会继续。"
      : "标签已保存，刷新页面查看。";
  return {
    lane: "vocal",
    job,
    heading,
    detail: live ? eta(job, "预计剩余约 ") : "任务已结束",
    value: job.completed + fraction,
    max: Math.max(1, total),
    notes:
      notes +
      (job.skipped
        ? " · 已跳过 " + job.skipped + " 个已修改或不符合条件的资源"
        : ""),
    metrics: metrics(
      ["已处理", job.completed + " / " + total],
      ["已标注", job.labeled],
      ["待确认", job.review],
      ["失败", job.failed],
    ),
  };
}
