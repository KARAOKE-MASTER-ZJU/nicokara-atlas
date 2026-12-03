import type {
  MetadataSource,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";
// 邦邦采集阶段的单条演唱者（乐队或角色）署名证据
export interface PerformerCredit {
  name: string;
  kind: "group" | "person";
  source: MetadataSource;
  aliases?: string[];
}
// 邦邦单条歌曲采集证据（进入 catalog 跨库归并前的标准结构）
export interface SongEvidence {
  title: string;
  aliases: string[];
  performers: PerformerCredit[];
  vocalists?: PerformerCredit[];
  source: MetadataSource;
  songType: MetadataTrack["songType"];
  sourceType: string;
  basis: string;
}

/**
 * 构造 Bestdori 或 Moenotes 的标准化来源引用
 * @param source 来源标识
 * @param id 来源侧对象 ID
 * @param url 来源链接
 * @param collectedAt 采集时间（ISO 字符串）
 * @returns MetadataSource 对象
 */
export function sourceReference(
  source: "moenotes" | "bestdori",
  id: string,
  url: string,
  collectedAt: string,
): MetadataSource {
  return { id: source + ":" + id, source, sourceId: id, url, collectedAt };
}
// 单次采集阶段失败记录
export interface CollectionFailure {
  stage: string;
  url: string;
  status: number | null;
  reason: string;
  collectedAt: string;
}
// 邦邦采集汇总报告结构
export interface BandoriCollectionReport {
  collectedAt: string;
  region: string;
  sourceCounts: {
    bestdoriAllRegions?: number;
    bestdori?: number;
    moenotes?: number;
    moenotesRegions?: Record<string, number>;
  };
  failures: CollectionFailure[];
}
