import type {
  MetadataCatalog,
  MetadataProject,
  MetadataTrack,
  MetadataPerformer,
  MetadataReview,
} from "../catalog.js";

interface MusicRow {
  song_id: number | string;
  name: string;
  link: string;
  music_type: string;
}
interface DiscCredit {
  tax_id: number | string;
  type: string;
  name: string;
  link: string;
}
interface Recording {
  song_id: number | string;
  flag?: string | string[];
  unit?: DiscCredit[];
  member?: DiscCredit[];
  member_text?: string;
}
interface Disc {
  type: string;
  tax_id: number | string;
  song?: Recording[];
  music?: Recording[];
  setlist?: boolean;
  link: string;
}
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
import { createHash } from "node:crypto";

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
  {
    id: "idolmaster",
    name: "アイドルマスター",
    source: "fujiwarahaji",
    origin: "https://fujiwarahaji.me",
    api: "https://api.fujiwarahaji.me/v4/",
  },
];
export const key = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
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
export function addTrack(
  catalog: MetadataCatalog,
  project: MetadataProject,
  row: MusicRow,
  collectedAt: string,
) {
  if (!row.name || row.song_id == null || !row.link)
    throw new Error("Invalid music directory row");
  const id = `${project.source}:music:${row.song_id}`;
  const previous = catalog.tracks.find((t) => t.id === id);
  const track: MetadataTrack = {
    id,
    projectId: project.id,
    subproject: [
      "cg",
      "ml",
      "sc",
      "as",
      "sidem",
      "gakuen",
      "876",
      "joint",
    ].includes(row.music_type)
      ? row.music_type
      : null,
    title: row.name,
    aliases: null,
    language: null,
    songType: row.music_type === "cover" ? "cover" : null,
    sourceType: row.music_type || null,
    source: sourceRef(project, `music:${row.song_id}`, row.link, collectedAt),
  };
  if (previous) {
    for (const field of ["title", "subproject", "songType"] as const)
      if (previous[field] !== track[field])
        review(catalog, "source_field_changed", {
          trackId: id,
          field,
          previous: previous[field],
          incoming: track[field],
        });
    Object.assign(previous, track);
  } else {
    for (const candidate of catalog.tracks.filter(
      (t) => t.projectId === project.id && t.title === track.title,
    ))
      review(catalog, "possible_duplicate_track", {
        trackIds: [candidate.id, id].sort(),
        title: track.title,
      });
    catalog.tracks.push(track);
  }
  return track;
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
// Only recording-level credits are accepted. /music.member is deliberately never used.
export function addDisc(
  catalog: MetadataCatalog,
  project: MetadataProject,
  disc: Disc,
  collectedAt: string,
) {
  if (disc.type !== "disc" || !Array.isArray(disc.song ?? disc.music))
    throw new Error("Invalid disc response");
  const rows = (disc.song ?? disc.music)!;
  let skipped = 0;
  rows.forEach((row, index) => {
    if (!row.song_id) return; // MC and other non-song entries
    const flags = Array.isArray(row.flag)
      ? row.flag
      : String(row.flag || "").split(",");
    if (flags.includes("offvocal")) {
      skipped++;
      return;
    }
    const track = catalog.tracks.find(
      (t) => t.id === `${project.source}:music:${row.song_id}`,
    );
    if (!track) {
      review(catalog, "song_not_in_directory", {
        discId: disc.tax_id,
        songId: row.song_id,
      });
      return;
    }
    const members = Array.isArray(row.member) ? row.member : [];
    const units = Array.isArray(row.unit) ? row.unit : [];
    if (disc.setlist !== true) {
      review(catalog, "disc_without_recording_level_setlist", {
        trackId: track.id,
        discId: disc.tax_id,
      });
      return;
    }
    if (
      row.member_text ||
      [...members, ...units].some((p) => !p.tax_id || !p.name)
    ) {
      review(catalog, "unstructured_performer_credit", {
        trackId: track.id,
        discId: disc.tax_id,
        index,
        memberText: row.member_text || null,
      });
      return;
    }
    const credits = [...units, ...members];
    if (!credits.length) {
      review(catalog, "missing_recording_performer", {
        trackId: track.id,
        discId: disc.tax_id,
        index,
      });
      return;
    }
    const ids = credits.map((p) => {
      const id = `${project.source}:${p.type}:${p.tax_id}`;
      const performer: MetadataPerformer = {
        id,
        projectId: project.id,
        name: p.name,
        kind: p.type === "unit" ? "group" : "person",
        source: sourceRef(
          project,
          `${p.type}:${p.tax_id}`,
          p.link,
          collectedAt,
        ),
      };
      const previous = catalog.performers.find((v) => v.id === id);
      if (previous) {
        if (previous.name !== p.name)
          review(catalog, "performer_name_changed", {
            performerId: id,
            previous: previous.name,
            incoming: p.name,
          });
        Object.assign(previous, performer);
      } else catalog.performers.push(performer);
      return id;
    });
    const performerIds = [...new Set(ids)].sort();
    // Different arrangements are not silently folded into the same performer version.
    const variant = flags
      .filter((f) => !["orig", "gamever", ""].includes(f))
      .sort();
    const versionId = `metadata:${key(track.id, performerIds, variant)}`;
    const evidence = sourceRef(
      project,
      `disc:${disc.tax_id}:song:${row.song_id}:row:${index}`,
      disc.link,
      collectedAt,
    );
    const previousCredit = catalog.versions.find(
      (v) => v.id !== versionId && v.sources.some((s) => s.id === evidence.id),
    );
    if (previousCredit) {
      review(catalog, "recording_credit_changed", {
        sourceId: evidence.id,
        previousVersion: previousCredit.id,
        incomingVersion: versionId,
      });
      return;
    }
    const existing = catalog.versions.find((v) => v.id === versionId);
    if (existing) {
      const match = existing.sources.find((s) => s.id === evidence.id);
      if (match) Object.assign(match, evidence);
      else existing.sources.push(evidence);
    } else
      catalog.versions.push({
        id: versionId,
        trackId: track.id,
        projectId: project.id,
        performerIds,
        variant,
        language: null,
        songType: track.songType,
        sources: [evidence],
      });
  });
  return skipped;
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
