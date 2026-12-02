import { addTrack } from "#atlas-server/dist/modules/metadata/sources/fuji/catalog.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { libraryDiff } from "#atlas-server/dist/modules/metadata/review/preview-report.js";
import { previewUpdates } from "#atlas-server/dist/modules/metadata/review/preview.js";
import {
  mergeMetadataLibrary,
  importMetadataLibrary,
} from "#atlas-server/dist/modules/metadata/storage/library-import.js";
import {
  emptyCatalog,
  projects,
} from "#atlas-server/dist/modules/metadata/catalog.js";
const empty = { tracks: [], versions: [], videos: [], tags: [] };
test("preview distinguishes business fields from tag ordering and detects removals", () => {
  const before = {
    ...empty,
    tracks: [
      { id: "one", title: "旧名", tagIds: ["b", "a"] },
      { id: "two", title: "消失" },
    ],
  };
  const after = {
    ...empty,
    tracks: [
      { id: "one", title: "新名", tagIds: ["a", "b"] },
      { id: "three", title: "新增" },
    ],
  };
  const diff = libraryDiff(before, after).tracks;
  assert.equal(diff.added[0].id, "three");
  assert.equal(diff.removed[0].id, "two");
  assert.deepEqual(Object.keys(diff.updated[0].fields), ["title"]);
  assert.deepEqual(diff.orderOnly, ["one"]);
});
test("failed source preserves baseline and input files without a database", async () => {
  const root = await mkdtemp(join(tmpdir(), "atlas-preview-"));
  try {
    const fixture = await readFile(
      "tests/fixtures/published-library.json",
      "utf8",
    );
    const file = join(root, "library.json");
    await writeFile(file, fixture);
    const report = await previewUpdates({
      library: file,
      llfansRoot: join(root, "missing"),
      out: join(root, "result"),
    });
    assert.equal(report.stages[0].status, "failed");
    assert.equal(await readFile(file, "utf8"), fixture);
    for (const delta of Object.values(report.diff))
      assert.equal(
        delta.added.length + delta.removed.length + delta.updated.length,
        0,
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("production adapter uses the same merge result as local preview", async () => {
  const fixture = JSON.parse(
    await readFile("tests/fixtures/published-library.json", "utf8"),
  );
  const catalog = emptyCatalog();
  addTrack(
    catalog,
    projects[2],
    {
      name: "Synthetic preview regression song",
      song_id: 999999999,
      music_type: "cg",
      link: "https://fujiwarahaji.me/music/cg/999999999",
    },
    "2026-10-12T00:00:00Z",
  );
  const result = mergeMetadataLibrary(fixture, catalog),
    before = JSON.stringify(fixture);
  const queries = [];
  const client = {
    query: async (sql, values) => {
      queries.push({ sql, values });
      return {
        rows: sql.startsWith("SELECT data")
          ? [{ data: fixture, version: "test" }]
          : sql.startsWith("INSERT INTO resource_search_jobs")
            ? [{ id: "search-test" }]
            : [],
      };
    },
    release() {},
  };
  const report = await importMetadataLibrary(
    { connect: async () => client },
    catalog,
  );
  const { resourceSearch, ...importReport } = report;
  assert.deepEqual(importReport, result.report);
  assert.deepEqual(resourceSearch, { songs: 1, jobIds: ["search-test"] });
  assert.equal(JSON.stringify(fixture), before);
  assert.equal(report.addedTracks, 1);
  assert.equal(
    JSON.stringify(result.library.videos),
    JSON.stringify(fixture.videos),
  );
  const write = queries.find((q) => q.sql.startsWith("UPDATE library_state"));
  if (write) assert.deepEqual(write.values[0], result.library);
  else assert.equal(result.report.changed, false);
});
