import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LibraryData } from "@/modules/library/model.js";
import type { LibraryPolicyReport } from "@/modules/metadata/reconcile/merge.js";
function compareRows<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Map(before.map((row) => [row.id, row]));
  const next = new Set(after.map((row) => row.id));
  const added = after.filter((row) => !old.has(row.id));
  const removed = before.filter((row) => !next.has(row.id));
  const orderOnly: string[] = [];
  const updated = after.flatMap((item) => {
    const prior = old.get(item.id);
    if (!prior) return [];
    const left: Record<string, unknown> = { ...prior };
    const right: Record<string, unknown> = { ...item };
    const fields = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].filter((key) => {
      if (JSON.stringify(left[key]) === JSON.stringify(right[key]))
        return false;
      if (key === "tagIds") {
        const priorTags = (left[key] || []) as string[];
        const nextTags = (right[key] || []) as string[];
        if (
          JSON.stringify([...priorTags].sort()) ===
          JSON.stringify([...nextTags].sort())
        ) {
          orderOnly.push(item.id);
          return false;
        }
      }
      return true;
    });
    return fields.length
      ? [
          {
            id: item.id,
            title: right.title || right.displayName || right.name || item.id,
            fields: Object.fromEntries(
              fields.map((key) => [
                key,
                { before: left[key] ?? null, after: right[key] ?? null },
              ]),
            ),
          },
        ]
      : [];
  });
  return { added, updated, removed, orderOnly };
}
export function libraryDiff(before: LibraryData, after: LibraryData) {
  return {
    tracks: compareRows(before.tracks, after.tracks),
    versions: compareRows(before.versions, after.versions),
    videos: compareRows(before.videos, after.videos),
    tags: compareRows(before.tags, after.tags),
  };
}
export interface Preview {
  sourceDelta?: unknown;
  library: LibraryData;
  sourceAt: string;
  mode: string;
  sourceTracks: number;
  reviews: unknown[];
  report: {
    manualOverrides?: unknown[];
    policy?: LibraryPolicyReport;
    original?: unknown;
    covers?: unknown;
  };
  excluded?: { song_id: string | number; title: string; reason?: string }[];
}
export type Stage =
  | { name: string; status: "failed"; error: string }
  | (Omit<Preview, "library"> & {
      name: string;
      status: "preview";
      library: undefined;
      diff: ReturnType<typeof libraryDiff>;
      restoredCandidates: { id: string; title: string; reason: string }[];
    });
interface PreviewReport {
  generatedAt: string;
  baselineVersion: string | null;
  baseline: string;
  localOnly: boolean;
  stages: Stage[];
  diff: ReturnType<typeof libraryDiff>;
}
export async function writePreview(
  out: string,
  current: LibraryData,
  report: PreviewReport,
) {
  const { stages } = report;
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, "library-preview.json"),
    JSON.stringify(current, null, 2) + "\n",
  );
  await writeFile(
    join(out, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  const lines = [
    "# 本地曲库自动更新预览",
    "",
    "本报告只读取输入文件，不连接数据库、不发布、不修改浏览器曲库。",
    "",
    `生成时间：${report.generatedAt}；基线版本：${report.baselineVersion ?? "本地文件"}`,
    "",
  ];
  for (const stage of stages) {
    lines.push(`## ${stage.name}`, "");
    if (stage.status === "failed") {
      lines.push(`失败：${stage.error}`, "");
      continue;
    }
    lines.push(
      `来源快照：${stage.sourceAt}；模式：${stage.mode}；候选歌曲：${stage.sourceTracks}`,
      "",
      "| 对象 | 新增 | 修改 | 删除 |",
      "| --- | ---: | ---: | ---: |",
    );
    for (const [kind, delta] of Object.entries(stage.diff))
      lines.push(
        `| ${kind} | ${delta.added.length} | ${delta.updated.length} | ${delta.removed.length} |`,
      );
    lines.push(
      "",
      `待核对：${stage.reviews.length}；人工字段保留记录：${stage.report.manualOverrides?.length ?? 0}；疑似重新加入已删除歌曲：${stage.restoredCandidates.length}`,
      "",
    );
    for (const item of stage.restoredCandidates)
      lines.push(`- 需确认：${item.title}；${item.reason}`);
    for (const item of stage.excluded || [])
      lines.push(
        `- 策略排除：${item.title}（来源ID ${item.song_id}）；${item.reason}`,
      );
    const policy = stage.report.policy;
    if (policy) {
      for (const id of policy.removedTracks)
        lines.push(`- 排除现有歌曲：${id}`);
      for (const mapping of policy.itemRemaps)
        lines.push(`- 合并关联：${mapping.from} → ${mapping.to}`);
    }
    for (const track of stage.diff.tracks.added.slice(0, 20))
      lines.push(`- 新增歌曲：${track.title}（${track.id}）`);
    for (const item of stage.diff.tracks.updated.slice(0, 10))
      lines.push(
        `- 修改歌曲：${item.title}；字段：${Object.keys(item.fields).join("、")}`,
      );
    lines.push("");
  }
  lines.push(
    "完整新增、修改前后字段、删除、来源变化和待核对证据见 `report.json`；合并后曲库见 `library-preview.json`。快照预览不证明来源当前可用，也不表示这些变化已发布。",
    "",
  );
  await writeFile(join(out, "REPORT.md"), lines.join("\n"));
}
