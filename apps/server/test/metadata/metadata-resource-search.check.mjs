import test from "node:test";
import assert from "node:assert/strict";
import { queueImportedSongs } from "../../dist/domains/metadata/metadata-resource-search.js";
import { metadataUpdateResult } from "../../dist/domains/schedules/metadata-process.js";

test("imports queue only newly inserted songs on the import transaction", async () => {
  const before = { tracks: [{ id: "old" }] },
    after = { tracks: [{ id: "old" }, { id: "new" }] };
  let inserted = 0,
    ids;
  const client = {
    query: async (sql, args) => {
      assert(
        !["BEGIN", "COMMIT"].includes(sql),
        "must use the import transaction",
      );
      if (sql.startsWith("SELECT data")) return { rows: [{ data: after }] };
      if (sql.startsWith("INSERT INTO resource_search_jobs")) {
        inserted++;
        ids = JSON.parse(args[1]);
        return { rows: [{ id: "job", track_ids: ids }] };
      }
      return { rows: [] };
    },
  };
  assert.deepEqual(await queueImportedSongs(client, before, after), {
    songs: 1,
    jobIds: ["job"],
  });
  assert.deepEqual(ids, ["new"]);
  assert.deepEqual(await queueImportedSongs(client, after, after), {
    songs: 0,
    jobIds: [],
  });
  assert.equal(inserted, 1);
});
test("metadata summaries aggregate song and version imports without counting source totals", () => {
  const output = [
    "progress",
    JSON.stringify({ databaseImport: { tracks: 5000 } }),
    JSON.stringify({
      songLibraryImport: {
        addedTracks: 2,
        addedVersions: 3,
        resourceSearch: { songs: 2 },
      },
    }),
    JSON.stringify({
      coverLibraryImport: {
        addedTracks: 1,
        addedVersions: 2,
        pendingReviews: 4,
        resourceSearch: { songs: 1 },
      },
    }),
  ].join("\n");
  const result = metadataUpdateResult(output);
  assert.equal(result.stats.addedTracks, 3);
  assert.equal(result.stats.addedVersions, 5);
  assert.equal(result.stats.searchSongs, 3);
  assert.match(result.summary, /新增 3 首歌曲/);
  assert.match(result.summary, /3 首新歌/);
  const unchanged = metadataUpdateResult(
    JSON.stringify({
      libraryImport: {
        addedTracks: 0,
        updatedTracks: 7,
        addedVersions: 0,
        updatedVersions: 1,
      },
    }),
  );
  assert.match(unchanged.summary, /更新 7 首/);
  assert.match(unchanged.summary, /没有新歌/);
  const intermediate = metadataUpdateResult(
    JSON.stringify({
      libraryImport: {
        addedTracks: 0,
        updatedTracks: 369,
        updatedVersions: 4,
        changed: false,
      },
    }),
  );
  assert.equal(intermediate.stats.updatedTracks, 0);
  assert.equal(intermediate.stats.updatedVersions, 0);
  assert.throws(() => metadataUpdateResult("progress only"), /未返回导入统计/);
});
