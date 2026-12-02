import type {
  MetadataCatalog,
  MetadataProject,
  MetadataReview,
} from "../catalog.js";

interface Progress {
  status: string;
  detailsProcessed?: number;
  pendingDetails?: number;
  skippedOffVocal?: number;
}
interface Failure {
  projectId: string;
  url: string;
  reason: string;
  stage: string;
}
import { key } from "../../../modules/metadata/identity.js";

export const idolmasterProject: MetadataProject = {
  id: "idolmaster",
  name: "アイドルマスター",
  source: "fujiwarahaji",
  origin: "https://fujiwarahaji.me",
  api: "https://api.fujiwarahaji.me/v4/",
};

export const projects: MetadataProject[] = [
  {
    id: "love-live",
    name: "Love Live!",
    source: "llwiki",
    origin: "https://llwiki.org",
    api: "https://llwiki.org/api.php",
  },
  {
    id: "bang-dream",
    name: "BanG Dream!",
    source: "bandori",
    origin: "https://bandori.miraheze.org",
    api: "https://bandori.miraheze.org/w/api.php",
  },
  idolmasterProject,
];
export const emptyCatalog = (): MetadataCatalog => ({
  schemaVersion: 1,
  projects,
  tracks: [],
  performers: [],
  versions: [],
  sources: [],
  reviews: [],
});
export function sourceRef(
  project: MetadataProject,
  id: string,
  url: string,
  collectedAt: string,
) {
  return {
    id: `${project.source}:${id}`,
    source: project.source,
    sourceId: String(id),
    url,
    collectedAt,
  };
}
export function review(
  catalog: { reviews: MetadataReview[] },
  reason: string,
  evidence: Record<string, unknown>,
) {
  const id = key(reason, evidence);
  if (!catalog.reviews.some((r) => r.id === id))
    catalog.reviews.push({ id, status: "pending", reason, evidence });
}
export function report(
  catalog: MetadataCatalog,
  failures: Failure[],
  progress: Record<string, Progress>,
) {
  return {
    generatedAt: new Date().toISOString(),
    note: "数量为已采集记录，不代表完整率；零条且状态失败不表示没有曲目。",
    progress,
    failures,
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      directoryTracks: catalog.tracks.filter((t) => t.projectId === p.id)
        .length,
      verifiedVersions: catalog.versions.filter((v) => v.projectId === p.id)
        .length,
      status: progress[p.id]?.status || "not_started",
      subprojects: [
        ...new Set(
          catalog.tracks
            .filter((t) => t.projectId === p.id)
            .map((t) => t.subproject),
        ),
      ].map((subproject) => ({
        subproject,
        tracks: catalog.tracks.filter(
          (t) => t.projectId === p.id && t.subproject === subproject,
        ).length,
      })),
    })),
    performers: catalog.performers.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      projectId: p.projectId,
      versions: catalog.versions.filter((v) => v.performerIds.includes(p.id))
        .length,
    })),
    pendingReviews: catalog.reviews.length,
  };
}

export function formatReport(value: ReturnType<typeof report>) {
  const groups = value.performers.filter((p) => p.kind === "group");
  const lines = [
    "# 实际采集报告",
    "",
    `统计时间：${new Date(value.generatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}（Asia/Shanghai）`,
    "",
    value.note,
    "",
    "| 企划 | 目录记录 | 确认原唱 | 状态 |",
    "| --- | ---: | ---: | --- |",
    ...value.projects.map(
      (p) =>
        `| ${p.name} | ${p.directoryTracks} | ${p.verifiedVersions} | ${p.status} |`,
    ),
    "",
    "## 实际组合数量",
    "",
    "| 组合原文 | 关联原唱 |",
    "| --- | ---: |",
    ...groups.map((p) => `| ${p.name} | ${p.versions} |`),
    "",
    "未识别团体数量未知，不记为零。个人演唱者逐项数量见 report.json.performers。组合计数可能交叉，不能相加作为总版本数。",
    "",
    `待核对：${value.pendingReviews} 项。`,
    "",
    "## 断点与失败",
    "",
    ...Object.entries(value.progress).map(
      ([id, p]) =>
        `- ${id}：${p.status}；当次处理详情 ${p.detailsProcessed ?? "未知"}，待处理 ${p.pendingDetails ?? "未知"}，当次明确排除 offvocal ${p.skippedOffVocal ?? "未知"}。`,
    ),
    ...value.failures.map(
      (f) => `- ${f.projectId}：${f.url} — ${f.reason}（${f.stage}）`,
    ),
    "",
    "## 限制与继续",
    "",
    "- Wiki 访问失败时不换库；原唱提取器需要可读真实样本验证。候选目录不当作确认歌曲。",
    "- /music.member 历史汇总名单不用于分版；setlist=false 和无录音级证据的收录待核对。未知语言、别名、原创类型为 null。",
    "- 未自动执行数据库迁移或发布；入库命令与测试说明见 scripts/metadata/README.md。",
    "- 继续断点：pnpm run metadata:collect --limit=100；不限详情批次：pnpm run metadata:collect。",
    "- 来源：アイマス楽曲DB ふじわらはじめ https://fujiwarahaji.me/ ，CC BY-NC 4.0；结果经结构化转换。",
    "",
  ];
  return lines.join("\n");
}
