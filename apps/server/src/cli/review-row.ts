import type { ImportReview } from "../domains/resources/model.js";
export interface ReviewRow extends ImportReview {
  id: string;
  track_id?: string;
  track_ids?: string[];
  payload: ImportReview["payload"] & {
    partCount?: number;
    candidateIds?: string[];
  };
}
