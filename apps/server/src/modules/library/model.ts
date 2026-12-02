import { validateLibrary as validateSnapshot } from "@atlas/shared/rules/backup-data";
import type { SongVersion, Tag, Track } from "../../types.js";
import type { VideoWeightMetadata } from "@atlas/bilibili";

/** A source citation stored with a library credit. Providers define their own collection models. */
export interface SourceReference {
  id: string;
  source: string;
  sourceId: string;
  url: string;
  collectedAt: string;
}

export type LibraryTag = Tag & {
  scope: NonNullable<Tag["scope"]>;
  userEdited?: unknown;
  sidebarGroup?: unknown;
  uploaderId?: string;
  aliases?: string[];
  status?: string;
  sidebarScope?: string;
};

export interface ResourceCheck {
  status: "available" | "unavailable";
  checkedAt?: string;
  unavailableAt?: string;
  reason?: string;
  reasonCode?: string;
  upstreamCode?: number;
  cid?: string | number;
}

export interface LibraryVideo {
  id: string;
  songVersionId: string;
  title: string;
  url: string;
  tagIds: string[];
  available?: boolean;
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

export interface LibraryTrack extends Track {
  title: string;
  aliases: string[];
  tagIds: string[];
  note?: string;
  additionalIds?: string[];
  mergedTrackRecords?: LibraryTrack[];
  importReview?: { status?: string; candidateIds?: string[] };
}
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

export interface LibraryData {
  tags: LibraryTag[];
  tracks: LibraryTrack[];
  versions: LibraryVersion[];
  videos: LibraryVideo[];
}

export interface LibraryRow {
  data: LibraryData;
  version: string;
}

// The shared validator returns a JSON clone. The mutable server view includes
// optional metadata used by the existing tag derivation rules.
export const validateLibrary = validateSnapshot as (
  input: unknown,
) => LibraryData;
