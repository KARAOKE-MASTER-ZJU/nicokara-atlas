/** Collection sidecar schema; song release metadata is shared with the library. */
import type { SongReleaseDate } from './types';
export interface MetadataSource {
  id: string; source: 'llfans' | 'llwiki' | 'bandori' | 'fujiwarahaji' | 'bestdori' | 'moenotes';
  sourceId: string; url: string; collectedAt: string;
}
export interface MetadataProject { id: string; name: string; source: MetadataSource['source']; sources?: MetadataSource['source'][]; origin: string; api: string }
export interface MetadataTrack {
  releaseDate?: SongReleaseDate | null;
  id: string; projectId: string; subproject: string | null; title: string;
  aliases: string[] | null; language: string | null;
  songType: 'original' | 'cover' | null; sourceType: string | null; source: MetadataSource;
}
export interface MetadataPerformer {
  id: string; projectId: string; name: string; kind: 'person' | 'group' | null; source: MetadataSource;
}
export interface MetadataVersion {
  id: string; trackId: string; projectId: string; performerIds: string[];
  variant: string[]; language: string | null; songType: 'original' | 'cover' | null;
  sources: MetadataSource[];
  vocalistIds?: string[];
}
export interface MetadataReview { id: string; status: 'pending' | 'resolved' | 'ignored'; reason: string; evidence: Record<string, unknown> }
export interface MetadataCatalog {
  schemaVersion: 1; projects: MetadataProject[]; tracks: MetadataTrack[];
  performers: MetadataPerformer[]; versions: MetadataVersion[];
  sources: MetadataSource[]; reviews: MetadataReview[];
}
