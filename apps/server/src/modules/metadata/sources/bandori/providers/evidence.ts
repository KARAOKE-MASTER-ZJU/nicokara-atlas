import type {
  MetadataSource,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";
export interface PerformerCredit {
  name: string;
  kind: "group" | "person";
  source: MetadataSource;
  aliases?: string[];
}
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
export function sourceReference(
  source: "moenotes" | "bestdori",
  id: string,
  url: string,
  collectedAt: string,
): MetadataSource {
  return { id: source + ":" + id, source, sourceId: id, url, collectedAt };
}
export interface CollectionFailure {
  stage: string;
  url: string;
  status: number | null;
  reason: string;
  collectedAt: string;
}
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
