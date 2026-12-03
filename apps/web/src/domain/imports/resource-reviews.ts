import {
  sourceCandidateQuery,
  sourceImportCandidates,
} from "@atlas/shared/rules/new-resource-rules";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";

export interface ReviewPart {
  readonly page: number;
  readonly part?: string;
  readonly duration?: string | number;
}
export interface ResourceReview {
  readonly id: string;
  readonly item: {
    readonly title: string;
    readonly bvid: string;
    readonly author: string;
  };
  readonly part: ReviewPart;
  readonly reason: string;
}
export interface ResourceReviews {
  readonly items: readonly ResourceReview[];
  readonly total: number;
}
export interface ReviewTarget {
  readonly trackId: string;
  readonly versionId?: string;
}
export type ReviewChoice =
  | { readonly action: "match"; readonly targets: readonly ReviewTarget[] }
  | { readonly action: "unclassified" | "ignore" };

const reasons: Record<string, string> = {
  "conflicting-song": "标题与分 P 不一致",
  "ambiguous-song": "歌曲不唯一",
  "ambiguous-version": "原唱不唯一",
  "identity-conflict": "歌名或歌手待确认",
  "uncertain-part-credit": "分 P 歌手待确认",
  placeholder: "可能是预告或占位视频",
  fuzzy: "仅有模糊候选",
};
export function reviewReason(reason: string) {
  return reasons[reason] ?? "归属待核对";
}

export function reviewDuration(value: string | number | undefined) {
  if (typeof value === "string" && value.includes(":")) return value;
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(total / 3600),
    minutes = Math.floor((total % 3600) / 60),
    seconds = String(total % 60).padStart(2, "0");
  return hours
    ? hours + ":" + String(minutes).padStart(2, "0") + ":" + seconds
    : minutes + ":" + seconds;
}

export function makeReviewMatcher(catalog: CatalogSnapshot) {
  type Options = ReturnType<
    typeof sourceImportCandidates<CatalogSnapshot["tracks"][number]>
  >;
  const cache = new Map<string, Options>();
  function matches(query: string, automatic: boolean): Options {
    const key = JSON.stringify([query, automatic]);
    const prior = cache.get(key);
    if (prior) return prior;
    const found = sourceImportCandidates(catalog.tracks, query, {
      automatic,
      versions: catalog.versions,
    });
    if (cache.size >= 100) cache.clear();
    cache.set(key, found);
    return found;
  }
  return (review: ResourceReview, input = ""): Options => {
    const query = input.trim();
    if (query) return matches(query, false);
    const automatic = [
      ...new Set([
        sourceCandidateQuery(review.item, review.part),
        review.item.title,
      ]),
    ].flatMap((value) => matches(value, true));
    return [
      ...new Map(automatic.map((item) => [item.track.id, item])).values(),
    ];
  };
}
