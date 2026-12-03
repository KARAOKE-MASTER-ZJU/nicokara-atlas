import { validateLibrary as validateSnapshot } from "@atlas/shared/rules/backup-data";
import type { SongVersion, Tag, Track } from "@/types.js";
import type { VideoWeightMetadata } from "@atlas/bilibili";

// 曲库归属或元数据记录附带的外部来源引用
export interface SourceReference {
  id: string;
  source: string;
  sourceId: string;
  url: string;
  collectedAt: string;
}

// 服务端可变标签结构，包含人工编辑标记、侧边栏分组与 UP 主关联字段
export type LibraryTag = Tag & {
  scope: NonNullable<Tag["scope"]>;
  userEdited?: unknown;
  sidebarGroup?: unknown;
  uploaderId?: string;
  aliases?: string[];
  status?: string;
  sidebarScope?: string;
};

// 视频资源的可用性检测记录
export interface ResourceCheck {
  status: "available" | "unavailable";
  checkedAt?: string;
  unavailableAt?: string;
  reason?: string;
  reasonCode?: string;
  upstreamCode?: number;
  cid?: string | number;
}

// 服务端视频资源实体
export interface LibraryVideo {
  id: string;
  songVersionId: string;
  title: string;
  url: string;
  tagIds: string[];
  available?: boolean;
  // 标记新增资源是否允许被挂上待审核标签
  reviewEligible?: boolean;
  note?: string;
  uploader?: string;
  uploaderId?: string | number | null;
  sourceTitle?: string;
  sourcePartTitle?: string;
  sourceTags?: string[];
  platform?: string;
  duration?: string | number;
  priority?: number;
  weightMetadata?: VideoWeightMetadata;
  resourceCheck?: ResourceCheck;
}

// 服务端曲目实体，含合并快照与导入审核状态
export interface LibraryTrack extends Track {
  title: string;
  aliases: string[];
  tagIds: string[];
  note?: string;
  additionalIds?: string[];
  mergedTrackRecords?: LibraryTrack[];
  importReview?: { status?: string; candidateIds?: string[] };
}

// 服务端演唱版本实体，含合并记录、翻唱来源与原唱归属证据
export interface LibraryVersion extends SongVersion {
  tagIds: string[];
  note?: string;
  additionalIds?: string[];
  mergedVersionRecords?: LibraryVersion[];
  bandoriCoverSource?: { versionId: string };
  bandoriCoverCredits?: {
    versionId: string;
    trackId: string;
    performerNames: string[];
    tagIds: string[];
    sources: SourceReference[];
  }[];
  originalArtistSource?: {
    provider: string;
    selectedAt: string;
    artists: { id: string; name: string }[];
    evidence: {
      type: string;
      url: string;
      title: string;
      sourceTitle: string;
      sourceCredit: string;
    }[];
  };
}

// 完整曲库 JSONB 文档结构
export interface LibraryData {
  tags: LibraryTag[];
  tracks: LibraryTrack[];
  versions: LibraryVersion[];
  videos: LibraryVideo[];
}

// library_state 表记录结构，包含曲库数据与修订号
export interface LibraryRow {
  data: LibraryData;
  version: string;
}

// 共享校验器返回深拷贝后的快照，转为服务端可变视图以供派生标签规则修改
export const validateLibrary = validateSnapshot as (
  input: unknown,
) => LibraryData;
