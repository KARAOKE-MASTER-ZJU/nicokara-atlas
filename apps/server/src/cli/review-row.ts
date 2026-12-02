import type { ImportReview } from "../modules/resources/imports/repository.js";
export interface ReviewRow extends ImportReview {
  id: string;
  track_id?: string;
  track_ids?: string[];
  payload: ImportReview["payload"] & {
    partCount?: number;
    candidateIds?: string[];
  };
}
