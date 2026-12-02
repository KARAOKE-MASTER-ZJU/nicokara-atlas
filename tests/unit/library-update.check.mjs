import test from "node:test";
import assert from "node:assert/strict";
import * as changes from "@atlas/shared/rules/library-changes";
import { readLibraryUpdate } from "#atlas-server/dist/domains/library/service.js";
const data = () => ({
  tags: [],
  tracks: [{ id: "a", title: "Song", tagIds: [] }],
  versions: [],
  videos: [],
});

test("requesting the current library version returns unchanged without a snapshot", async () => {
  const pool = { query: async () => ({ rows: [{ version: "v1" }] }) };
  assert.deepEqual(await readLibraryUpdate(pool, "v1"), {
    version: "v1",
    unchanged: true,
  });
});

test("small updates include exact changes and preserve record ordering", async () => {
  const base = data();
  base.tracks.push({
    id: "b",
    title: "Other",
    tagIds: [],
    note: "x".repeat(5000),
  });
  const next = structuredClone(base);
  next.tracks.reverse();
  next.tracks[1].title = "Updated";
  const pool = {
    query: async (sql) => ({
      rows: [
        sql.startsWith("SELECT version")
          ? { version: "v2" }
          : sql.includes("library_history")
            ? { version: "v1", data: base }
            : { version: "v2", data: next },
      ],
    }),
  };
  const result = await readLibraryUpdate(pool, "v1");
  assert.ok(result.delta);
  assert.deepEqual(
    JSON.parse(JSON.stringify(changes.applyDelta(base, result.delta))),
    next,
  );
});

test("expired history falls back to a complete snapshot", async () => {
  const current = { version: "v2", data: data() };
  const pool = {
    query: async (sql) => ({
      rows: sql.includes("library_history")
        ? []
        : [sql.startsWith("SELECT version") ? { version: "v2" } : current],
    }),
  };
  assert.deepEqual(await readLibraryUpdate(pool, "expired"), current);
});

test("recent exact snapshots support deltas when throttled background history has no baseline", async () => {
  const { readLibrary } =
    await import("#atlas-server/dist/domains/library/service.js");
  const base = data();
  base.tracks.push({
    id: "stable",
    title: "Other",
    tagIds: [],
    note: "x".repeat(10000),
  });
  let current = { version: "recent-a", data: base };
  const pool = {
    query: async (sql) => {
      if (sql.includes("library_history")) return { rows: [] };
      return {
        rows: [
          sql.startsWith("SELECT version")
            ? { version: current.version }
            : structuredClone(current),
        ],
      };
    },
  };
  const exposed = await readLibrary(pool);
  exposed.data.tracks[0].title = "Caller mutation";
  current = { version: "recent-b", data: structuredClone(base) };
  current.data.tracks[0].title = "Background update";
  const result = await readLibraryUpdate(pool, "recent-a");
  assert.ok(result.delta);
  assert.deepEqual(
    JSON.parse(JSON.stringify(changes.applyDelta(base, result.delta))),
    current.data,
  );
  const otherPool = {
    query: async (sql) => ({
      rows: sql.includes("library_history")
        ? []
        : [
            sql.startsWith("SELECT version")
              ? { version: current.version }
              : current,
          ],
    }),
  };
  assert.deepEqual(await readLibraryUpdate(otherPool, "recent-a"), current);
});
