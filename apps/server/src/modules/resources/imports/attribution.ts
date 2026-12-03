import type { LibraryData } from "@/modules/library/model.js";
import type { BilibiliPart, DetailedVideo } from "@atlas/bilibili";
import {
  planSourceImport,
  sourceCandidateQuery,
  sourceImportCandidates,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";

export type ReviewStatus = "pending" | "resolved" | "ignored";

export interface ReviewPart {
  part: BilibiliPart;
  candidateIds?: string[];
  reason?: string;
}

type SourcePart = ReturnType<typeof planSourceImport>[number];

type PartDestination =
  | { kind: "skip" | "unclassified" }
  | { kind: "track"; trackId: string; versionId: string | null }
  | { kind: "review"; entry: ReviewPart };

interface PlannedPart {
  entry: SourcePart;
  id: string;
  destination: PartDestination;
}

function unmatchedDestination(
  data: LibraryData,
  item: DetailedVideo,
  entry: SourcePart,
): PartDestination {
  const suggestions = sourceImportCandidates(
    data.tracks,
    sourceCandidateQuery(item, entry.part),
    { automatic: true, versions: data.versions },
  );
  const candidateIds = [
    ...new Set([
      ...entry.candidateIds,
      ...suggestions.map((match) => match.track.id),
    ]),
  ];
  // Split vocals, MV/live compilations and collaborations can contain multiple songs even with no name match.
  const needsReview = /(?:分词版|mv\s*&\s*live|live现场|cp联动)/iu.test(
    item.title,
  );
  if (!candidateIds.length && !needsReview && entry.status !== "review")
    return { kind: "unclassified" };
  return {
    kind: "review",
    entry: {
      ...entry,
      candidateIds,
      reason: entry.status === "review" ? entry.reason : "fuzzy",
    },
  };
}

export function planVideoParts(data: LibraryData, item: DetailedVideo) {
  const existing = new Set(
    data.videos.map((video) => resourceIdentity(video.url)),
  );
  const parts = planSourceImport(data.tracks, item, data.versions).map(
    (entry): PlannedPart => {
      const id = importPartId(item, entry.part);
      if (entry.trackId)
        return {
          entry,
          id,
          destination: {
            kind: "track",
            trackId: entry.trackId,
            versionId: entry.versionId,
          },
        };
      const destination = existing.has(id)
        ? { kind: "skip" as const }
        : unmatchedDestination(data, item, entry);
      return { entry, id, destination };
    },
  );
  return {
    parts,
    trackCount: data.tracks.length,
    versionCount: data.versions.length,
  };
}

export function choosePartDestination(
  data: LibraryData,
  item: DetailedVideo,
  part: PlannedPart,
  catalogExtended: boolean,
  status?: ReviewStatus,
): PartDestination {
  if (status && status !== "resolved") return { kind: "skip" };
  const alreadyAdded = data.videos.some(
    (video) => resourceIdentity(video.url) === part.id,
  );
  // A removed match can be proposed again. A curated resource stays on its assigned songs.
  if (alreadyAdded && (status === "resolved" || !part.entry.trackId))
    return { kind: "skip" };
  // Earlier parts of this same upload can create the unclassified track or a singer version.
  // Use those new names for fuzzy suggestions, as we would on the next import.
  if (catalogExtended && !part.entry.trackId)
    return unmatchedDestination(data, item, part.entry);
  return part.destination;
}

export function importPartId(item: DetailedVideo, part: BilibiliPart) {
  return resourceIdentity(
    `https://www.bilibili.com/video/${item.bvid}/?p=${part.page || 1}`,
  );
}
