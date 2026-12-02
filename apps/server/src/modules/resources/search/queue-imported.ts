import type { PoolClient } from "pg";
import type { LibraryData } from "../../library/model.js";
import * as searchRepository from "../../../domains/resources/search-repository.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "../../../domains/accounts/repository.js";

// Queue new songs in the same transaction as their import, so retrying an
// import cannot lose the search request or search existing songs again.
export async function queueImportedSongs(
  client: PoolClient,
  before: LibraryData,
  after: LibraryData,
) {
  const existing = new Set(before.tracks.map((track) => track.id));
  const ids = after.tracks
    .filter((track) => !existing.has(track.id))
    .map((track) => track.id);
  const jobIds = [];
  const actor = {
    id: "metadata-import",
    username: "数据库更新",
    kind: "system",
  };
  for (let start = 0; start < ids.length; start += 10000) {
    const chunk = ids.slice(start, start + 10000);
    // Do not lock existing search jobs while holding the library row: their
    // result writer locks jobs before the library. Only new track IDs enter
    // this job, and the library row lock makes repeated imports idempotent.
    const job = (
      await searchRepository.queueNewMetadataSongs(client, [
        randomUUID(),
        JSON.stringify(chunk),
        JSON.stringify(actor),
        JSON.stringify(Object.fromEntries(chunk.map((id) => [id, actor]))),
      ])
    ).rows[0];
    await recordActivity(client, actor, "search.submit", {
      jobId: job.id,
      trackIds: chunk,
    });
    jobIds.push(job.id);
  }
  return { songs: ids.length, jobIds: [...new Set(jobIds)] };
}
