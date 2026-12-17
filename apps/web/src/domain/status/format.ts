import type { TaskRun } from "@/services/api/status-client.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const dayStart = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** 时刻：今天只写时分，前后一天写「昨天 / 明天」，再远写日期 */
export function clock(iso: string, now = Date.now()) {
  const at = new Date(iso);
  const time = pad(at.getHours()) + ":" + pad(at.getMinutes());
  const days = Math.round((dayStart(at.getTime()) - dayStart(now)) / 86400_000);
  if (days === 0) return time;
  if (days === 1) return "明天 " + time;
  if (days === -1) return "昨天 " + time;
  return at.getMonth() + 1 + "月" + at.getDate() + "日 " + time;
}

/** 多久以前 */
export function ago(iso: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + " 小时前";
  return Math.floor(hours / 24) + " 天前";
}

/** 持续了多久（服务已运行多久） */
export function duration(iso: string, now = Date.now()) {
  const minutes = Math.max(Math.floor((now - Date.parse(iso)) / 60000), 0);
  if (minutes < 60) return minutes + " 分钟";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + " 小时";
  return Math.floor(hours / 24) + " 天";
}

/** 预计多久后恢复（B 站通道暂停时间，最长 5 分钟） */
export function remain(iso: string, now = Date.now()) {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "即将恢复";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return "约 " + seconds + " 秒后恢复";
  return "约 " + Math.ceil(seconds / 60) + " 分钟后恢复";
}

export function runTitle(run: TaskRun) {
  if (run.kind === "subscription") return "订阅「" + run.label + "」";
  if (run.kind === "availability") return "失效检查";
  if (run.kind === "job") return run.label ?? "外部任务";
  return "手动添加";
}

const progressCount = (run: TaskRun, key: string) => {
  const value = run.progress[key];
  return typeof value === "number" ? value : 0;
};

const vocalModelNames: Readonly<Record<string, string>> = {
  "panns-mobilenetv2": "PANNs",
  "kim-vocal-2": "Kim",
};

/** 人声检测模型显示名；旧版 worker 未传 model 时返回空字符串 */
export function vocalModelLabel(model?: string) {
  if (!model) return "";
  return vocalModelNames[model] ?? model;
}

/** 仅订阅扫描且明确记了 full: true 时视为完整扫描；旧记录没有该字段时不显示 */
export function isFullScan(run: TaskRun) {
  return run.kind === "subscription" && run.progress.full === true;
}

/** 进行中任务右上角的进度：失效检查是百分比，订阅扫描不知道总页数，写已读几页 */
export function runAnchor(run: TaskRun) {
  if (run.kind === "availability") {
    const due = progressCount(run, "due");
    const done = progressCount(run, "processed");
    return (due ? Math.floor((Math.min(done, due) / due) * 100) : 0) + "%";
  }
  if (run.kind === "subscription")
    return "已读 " + progressCount(run, "pages") + " 页";
  const total = progressCount(run, "total");
  if (run.kind === "job" && total)
    return (
      Math.floor((Math.min(progressCount(run, "done"), total) / total) * 100) +
      "%"
    );
  return "";
}

/** 新收录包括新获取中进入待审核和直接通过的资源。旧记录没有单独统计。 */
export function acquiredCounts(created: number, reviewing?: number, unit = "") {
  return [
    "新获取 " + created + unit,
    reviewing === undefined ? "" : "新收录 " + reviewing + unit,
  ];
}

/** 一条记录的结果数字；为 0 的次要项不写 */
export function runSummary(run: TaskRun) {
  const p = (key: string) => progressCount(run, key);
  const optional = (label: string, key: string) =>
    p(key) ? label + " " + p(key) : "";
  if (run.kind === "job")
    return p("total") ? "已处理 " + p("done") + " / " + p("total") : "";
  const reviewing =
    typeof run.progress.reviewing === "number"
      ? run.progress.reviewing
      : undefined;
  const acquired = acquiredCounts(p("created"), reviewing);
  const parts =
    run.kind === "availability"
      ? [
          "已查 " + p("processed") + " / " + p("due") + " 个视频",
          optional("状态变化", "changed"),
          optional("查不清", "unknown"),
          ...(run.progress.created !== undefined ? acquired : []),
        ]
      : run.kind === "subscription"
        ? [...acquired, "已在库 " + p("known"), optional("失败", "failed")]
        : [
            ...acquired,
            optional("已在库", "known"),
            optional("已排除", "excluded"),
            optional("失败", "failed"),
          ];
  return parts.filter(Boolean).join(" · ");
}
