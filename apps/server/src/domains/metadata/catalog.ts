import type { SourceReference } from "../../modules/library/model.js";

/** Collection sidecar schema. Existing Library/Track/SongVersion remains unchanged. */
export interface MetadataSource extends SourceReference {
  source:
    "llfans" | "llwiki" | "bandori" | "fujiwarahaji" | "bestdori" | "moenotes";
}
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
export interface MetadataPerformer extends SourcedMetadata {
  id: string;
  projectId: string;
  name: string;
  kind: "person" | "group" | null;
  aliases?: string[] | null;
  cv?: string | null;
  sourceEnsembleId?: string;
}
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
export interface MetadataReview {
  id: string;
  status: "pending" | "resolved" | "ignored";
  reason: string;
  evidence: Record<string, unknown>;
}
export interface MetadataCatalog {
  schemaVersion: 1;
  projects: MetadataProject[];
  tracks: MetadataTrack[];
  performers: MetadataPerformer[];
  versions: MetadataVersion[];
  sources: MetadataSource[];
  reviews: MetadataReview[];
}
