import type { LibraryData, LibraryRow } from "../../library/model.js";
import type { PoolClient } from "pg";
import type { Actor } from "../../../domains/accounts/model.js";
import { validateLibrary } from "../../library/model.js";
import { recordActivity } from "../../../domains/accounts/repository.js";
import {
  enforceRecordingStatus,
  enforceUploaderTags,
} from "../../library/tags.js";
import * as libraryRepository from "../../library/repository.js";

export async function saveImportedLibrary(
  client: PoolClient,
  row: LibraryRow,
  data: LibraryData,
  actor: Actor | null,
  jobId: string,
  { background = true } = {},
) {
  enforceUploaderTags(data);
  enforceRecordingStatus(data);
  validateLibrary(data);
  const version = await libraryRepository.replaceLockedLibrary(
    client,
    row,
    data,
    { background },
  );
  const oldTrackIds = new Set(row.data.tracks.map((t) => t.id));
  const oldResourceIds = new Set(row.data.videos.map((v) => v.id));
  await recordActivity(client, actor, "import.write", {
    jobId,
    version,
    previousVersion: row.version,
    trackIds: data.tracks
      .filter((t) => !oldTrackIds.has(t.id))
      .map((t) => t.id),
    resourceIds: data.videos
      .filter((v) => !oldResourceIds.has(v.id))
      .map((v) => v.id),
  });
}
