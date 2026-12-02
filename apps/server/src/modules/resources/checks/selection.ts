import type { DatabaseQuery } from "../../../infra/db/database.js";
import type { LibraryVideo } from "../../library/model.js";
import { resourceUnavailable } from "../../library/availability.js";

export function resourceCheckEligible(
  video: LibraryVideo | undefined,
): video is LibraryVideo {
  // An owner-only video can become public. Keep checking it even while it is marked unavailable.
  return (
    !!video &&
    (!resourceUnavailable(video) ||
      video.resourceCheck?.reasonCode === "owner_only")
  );
}

export async function readIneligibleVideoIds(
  db: DatabaseQuery,
): Promise<Set<string>> {
  const result = await db.query<{ video: LibraryVideo }>(
    "SELECT video FROM library_state CROSS JOIN LATERAL jsonb_array_elements(data->'videos') AS resources(video) WHERE library_state.id='main' AND (video->>'available'='false' OR video->'resourceCheck'->>'status'='unavailable' OR video->'tagIds' ? 'resource-unavailable')",
  );
  return new Set(
    result.rows
      .filter(({ video }) => !resourceCheckEligible(video))
      .map(({ video }) => video.id),
  );
}
