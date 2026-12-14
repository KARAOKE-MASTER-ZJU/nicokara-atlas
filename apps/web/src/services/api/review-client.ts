import type { CatalogDocument } from "@atlas/shared/rules/catalog";
import { parseCatalog } from "@/domain/catalog/snapshot.ts";
import type { OpenReport } from "./submissions-client.ts";
import { apiRequest } from "./http.ts";

export type ExcludedKind = "song" | "video";
type ReviewRows = Pick<CatalogDocument, "songs" | "videos" | "uploaders">;
export async function readReviewQueue() {
  const data = (await apiRequest("/review/queue", {
    cache: "no-store",
  })) as ReviewRows & {
    version: string;
    reports: OpenReport[];
    excludedCounts: { songs: number; videos: number };
  };
  return {
    snapshot: parseCatalog({ ...data, categories: [] }),
    reports: data.reports,
    excludedCounts: data.excludedCounts,
  };
}

export async function readExcluded(
  kind: ExcludedKind,
  title: string,
  after: string | null,
) {
  const query = new URLSearchParams({ kind });
  if (title) query.set("q", title);
  if (after) query.set("after", after);
  const data = (await apiRequest("/review/excluded?" + query, {
    cache: "no-store",
  })) as ReviewRows & { nextCursor: string | null };
  return {
    ...parseCatalog({ ...data, version: "0", categories: [] }),
    nextCursor: data.nextCursor,
  };
}
