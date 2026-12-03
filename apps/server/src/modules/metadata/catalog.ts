import { key } from "./identity.js";
import type { SourceReference } from "@/modules/library/model.js";

// 采集侧元数据源引用（与曲库 Library/Track/SongVersion 解耦）
export interface MetadataSource extends SourceReference {
  source:
    "llfans" | "llwiki" | "bandori" | "fujiwarahaji" | "bestdori" | "moenotes";
}
// 企划基础信息（含默认来源与 API 入口）
export interface MetadataProject {
  id: string;
  name: string;
  source: MetadataSource["source"];
  sources?: MetadataSource["source"][];
  origin: string;
  api: string;
}
interface SourcedMetadata {
  source: MetadataSource;
  sources?: MetadataSource[];
}
// 采集曲目记录
export interface MetadataTrack extends SourcedMetadata {
  id: string;
  projectId: string;
  subproject: string | null;
  title: string;
  aliases: string[] | null;
  language: string | null;
  songType: "original" | "cover" | null;
  sourceType: string | null;
  typeConflict?: boolean;
}
// 采集演唱者（个人或组合）记录
export interface MetadataPerformer extends SourcedMetadata {
  id: string;
  projectId: string;
  name: string;
  kind: "person" | "group" | null;
  aliases?: string[] | null;
  cv?: string | null;
  sourceEnsembleId?: string;
}
// 采集曲目版本记录（关联曲目与演唱者/人声列表）
export interface MetadataVersion {
  id: string;
  trackId: string;
  projectId: string;
  performerIds: string[];
  variant: string[];
  language?: string | null;
  songType: "original" | "cover" | null;
  sources: MetadataSource[];
  source?: MetadataSource;
  vocalistIds?: string[];
}
// 待人工复核的异常或冲突记录
export interface MetadataReview {
  id: string;
  status: "pending" | "resolved" | "ignored";
  reason: string;
  evidence: Record<string, unknown>;
}
// 采集侧完整元数据目录快照（schemaVersion 固定为 1）
export interface MetadataCatalog {
  schemaVersion: 1;
  projects: MetadataProject[];
  tracks: MetadataTrack[];
  performers: MetadataPerformer[];
  versions: MetadataVersion[];
  sources: MetadataSource[];
  reviews: MetadataReview[];
}

// 偶像大师企划配置（主来源为 fujiwarahaji v4 API）
export const idolmasterProject: MetadataProject = {
  id: "idolmaster",
  name: "アイドルマスター",
  source: "fujiwarahaji",
  origin: "https://fujiwarahaji.me",
  api: "https://api.fujiwarahaji.me/v4/",
};

// 内置默认企划列表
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
/**
 * 创建一个空的元数据目录快照
 * @returns 初始化完成的空 MetadataCatalog
 */
export const emptyCatalog = (): MetadataCatalog => ({
  schemaVersion: 1,
  projects,
  tracks: [],
  performers: [],
  versions: [],
  sources: [],
  reviews: [],
});
/**
 * 构造单条来源引用记录
 * @param project 所属企划
 * @param id 来源侧唯一 ID
 * @param url 来源页面或接口 URL
 * @param collectedAt 采集时间（ISO 字符串）
 * @returns 标准化的 MetadataSource 对象
 */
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
/**
 * 向目录追加一条去重后的待复核记录
 * @param catalog 含 reviews 列表的目录对象
 * @param reason 复核原因标识
 * @param evidence 支撑排查的证据字段
 */
export function review(
  catalog: { reviews: MetadataReview[] },
  reason: string,
  evidence: Record<string, unknown>,
) {
  const id = key(reason, evidence);
  if (!catalog.reviews.some((r) => r.id === id))
    catalog.reviews.push({ id, status: "pending", reason, evidence });
}

/**
 * 校验元数据目录的结构完整性、来源域名合法性及关联一致性
 * @param catalog 待校验的元数据目录
 */
export function validateCatalog(catalog: MetadataCatalog) {
  if (catalog.schemaVersion !== 1)
    throw new Error("Unsupported metadata schema");
  // 校验顶层集合存在性及 ID 唯一性
  const sets = {} as Record<
    "projects" | "tracks" | "performers" | "versions" | "reviews",
    Set<string>
  >;
  for (const field of [
    "projects",
    "tracks",
    "performers",
    "versions",
    "reviews",
  ] as const) {
    if (!Array.isArray(catalog[field])) throw new Error(`Missing ${field}`);
    sets[field] = new Set(catalog[field].map((item) => item.id));
    if (sets[field].size !== catalog[field].length)
      throw new Error(`Duplicate ${field} IDs`);
  }
  // 校验曲目、演唱者与版本的企划归属、来源声明和白名单域名
  for (const item of [
    ...catalog.tracks,
    ...catalog.performers,
    ...catalog.versions,
  ]) {
    if (!sets.projects.has(item.projectId)) throw new Error("Unknown project");
    for (const source of item.sources || [item.source]) {
      const project = catalog.projects.find((p) => p.id === item.projectId);
      if (
        !source?.id ||
        !source.sourceId ||
        !source.url ||
        !(project!.sources || [project!.source]).includes(source.source) ||
        !Number.isFinite(Date.parse(source.collectedAt))
      )
        throw new Error("Invalid source");
      const hostname = new URL(source.url).hostname;
      const expected = {
        llfans: ["ll-fans.jp", "api.ll-fans.jp"],
        llwiki: ["llwiki.org"],
        bandori: ["bandori.miraheze.org"],
        fujiwarahaji: ["fujiwarahaji.me", "api.fujiwarahaji.me"],
        bestdori: ["bestdori.com"],
        moenotes: ["bdon.moe", "metadata.bdon.moe"],
      }[source.source];
      if (!expected?.includes(hostname))
        throw new Error("Source outside project origin");
    }
  }
  // 校验版本与曲目、演唱者、人声列表的引用完整性，并禁止跨企划关联
  for (const version of catalog.versions) {
    if (
      !sets.tracks.has(version.trackId) ||
      !Array.isArray(version.performerIds) ||
      !version.performerIds.length ||
      version.performerIds.some((id) => !sets.performers.has(id))
    )
      throw new Error("Dangling version association");
    if (
      catalog.tracks.find((t) => t.id === version.trackId)!.projectId !==
        version.projectId ||
      version.performerIds.some(
        (id) =>
          catalog.performers.find((p) => p.id === id)!.projectId !==
          version.projectId,
      )
    )
      throw new Error("Cross-project version association");
    if (
      version.vocalistIds &&
      (!Array.isArray(version.vocalistIds) ||
        version.vocalistIds.some(
          (id) =>
            !sets.performers.has(id) ||
            catalog.performers.find((p) => p.id === id)!.projectId !==
              version.projectId,
        ))
    )
      throw new Error("Dangling vocalist association");
  }
}
