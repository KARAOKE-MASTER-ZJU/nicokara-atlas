import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import { applyDelta, diff } from "@atlas/shared/rules/library-changes";
import { readFile } from "node:fs/promises";
import { createPool, transaction } from "../../dist/infra/db/database.js";
import {
  readLibrary,
  readLibraryVersion,
} from "../../dist/modules/library/read.js";
import {
  saveLibrary,
  saveLibraryChanges,
} from "../../dist/modules/library/write.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  requireLockedLibrary,
  replaceLockedLibrary,
} from "../../dist/modules/library/repository.js";
const schema = process.env.ATLAS_TEST_SCHEMA;
if (!/^atlas_test_[a-z0-9_]+$/.test(schema || ""))
  throw Error("Use an isolated ATLAS_TEST_SCHEMA");
const pool = createPool();
await pool.query(`CREATE SCHEMA ${schema}`);
await pool.end();
const isolated = createPool(
  process.env.DATABASE_URL +
    (process.env.DATABASE_URL.includes("?") ? "&" : "?") +
    `options=${encodeURIComponent("-c search_path=" + schema)}`,
);
const fixture = {
  tags: [{ id: "on", name: "On Vocal", scope: "video" }],
  tracks: [{ id: "t", title: "Song", aliases: [], tagIds: [] }],
  versions: [{ id: "v", trackId: "t", displayName: "Singer", tagIds: [] }],
  videos: [
    {
      id: "r",
      songVersionId: "v",
      title: "Video",
      url: "https://www.bilibili.com/video/BVtest/",
      tagIds: ["on"],
    },
  ],
};
const api = createTestApp(isolated),
  readonly = createTestApp(isolated, { readOnly: true });
const req = (handler, method, data, headers = {}) =>
  handler.inject({
    url: "https://test.local/api/library",
    method,
    headers: { "Content-Type": "application/json", ...headers },
    payload: JSON.stringify(data),
  });
try {
  await isolated.query(
    await readFile(
      new URL("../../resources/schema.sql", import.meta.url),
      "utf8",
    ),
  );
  const registration = await api.inject({
    url: "https://test.local/api/users/register",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    payload: JSON.stringify({
      username: "同步验收",
      password: "local-integration-only",
    }),
  });
  assert.equal(registration.statusCode, 201);
  const auth = {
    Cookie: (registration.headers["set-cookie"] ?? null).split(";")[0],
  };
  const base = await saveLibrary(isolated, fixture, null),
    a = structuredClone(base.data),
    b = structuredClone(base.data);
  a.tracks[0].title = "Local title";
  b.tracks[0].note = "Remote note";
  await Promise.all([
    saveLibraryChanges(isolated, diff(base.data, a)),
    saveLibraryChanges(isolated, diff(base.data, b)),
  ]);
  let current = await readLibrary(isolated);
  assert.equal(current.data.tracks[0].title, "Local title");
  assert.equal(current.data.tracks[0].note, "Remote note");
  assert.equal(
    (await readLibraryVersion(isolated, base.version)).data.tracks[0].title,
    "Song",
  );
  const loser = structuredClone(base.data);
  loser.tracks[0].title = "Loser";
  loser.tracks[0].aliases = ["Must not partially apply"];
  let response = await req(
    api,
    "PATCH",
    { changes: diff(base.data, loser) },
    auth,
  );
  assert.equal(response.statusCode, 409);
  assert.equal((await response.json()).conflicts[0].field, "title");
  assert.equal((await readLibrary(isolated)).version, current.version);
  assert.deepEqual((await readLibrary(isolated)).data.tracks[0].aliases, []);
  await saveLibraryChanges(isolated, diff(base.data, a));
  assert.equal((await readLibrary(isolated)).version, current.version);
  const compact = await saveLibraryChanges(isolated, diff(base.data, a), {
    compact: true,
    baseVersion: base.version,
  });
  assert.equal(compact.baseVersion, base.version);
  assert.equal(Object.hasOwn(compact, "data"), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(applyDelta(base.data, compact.delta))),
    current.data,
  );
  const noChanges = await saveLibraryChanges(isolated, [], {
    compact: true,
    baseVersion: current.version,
  });
  assert.equal(noChanges.delta.videos.upsert.length, 0);
  assert.equal(noChanges.delta.tracks.upsert.length, 0);
  const unavailable = await saveLibraryChanges(isolated, [], {
    compact: true,
    baseVersion: "missing-history",
  });
  assert.ok(unavailable.data);
  assert.equal(unavailable.version, current.version);
  const raceBase = current,
    left = structuredClone(current.data),
    right = structuredClone(current.data);
  left.tracks[0].title = "Race A";
  right.tracks[0].title = "Race B";
  const race = await Promise.allSettled([
    saveLibraryChanges(isolated, diff(raceBase.data, left)),
    saveLibraryChanges(isolated, diff(raceBase.data, right)),
  ]);
  assert.equal(race.filter((v) => v.status === "fulfilled").length, 1);
  assert.equal(
    race.find((v) => v.status === "rejected").reason.code,
    "LIBRARY_CONFLICT",
  );
  current = await readLibrary(isolated);
  const background = structuredClone(current.data),
    human = structuredClone(current.data);
  background.videos.push({ ...background.videos[0], id: "background" });
  human.tracks[0].note = "Human note";
  // A background import and a foreground editor can work on the same snapshot.
  // A stale full replacement must fail; a disjoint incremental edit can merge.
  const staleSave = await transaction(isolated, async (client) => {
    const locked = await requireLockedLibrary(client);
    await replaceLockedLibrary(client, locked, background);
    const pending = req(
      api,
      "PUT",
      { data: human, expectedVersion: current.version },
      auth,
    );
    return { pending: Promise.resolve(pending) };
  });
  assert.equal((await staleSave.pending).statusCode, 409);
  await saveLibraryChanges(isolated, diff(current.data, human));
  const merged = await readLibrary(isolated);
  assert.equal(merged.data.videos.length, 2);
  assert.equal(merged.data.tracks[0].note, "Human note");
  const deleted = structuredClone(human);
  deleted.tracks = [];
  deleted.versions = [];
  deleted.videos = [];
  response = await req(api, "PATCH", { changes: diff(human, deleted) }, auth);
  assert.equal(response.statusCode, 409);
  assert.equal((await response.json()).conflicts[0].group, "relations");
  assert.equal((await readLibrary(isolated)).version, merged.version);
  assert.equal((await req(api, "PATCH", { changes: [] })).statusCode, 401);
  assert.equal(
    (
      await req(
        api,
        "PATCH",
        { changes: [] },
        { ...auth, Origin: "https://evil.test" },
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (await req(readonly, "PATCH", { changes: [] }, auth)).statusCode,
    503,
  );
  assert.equal(
    (
      await req(
        api,
        "PATCH",
        { changes: [{ group: "unknown", id: "t", type: "remove" }] },
        auth,
      )
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await req(
        api,
        "PUT",
        { data: fixture, expectedVersion: base.version },
        auth,
      )
    ).statusCode,
    409,
  );
  console.log(
    "PASS: PostgreSQL concurrent field merges, same-field conflicts, idempotency, background imports, relational rollback, historical baselines, legacy protection, PATCH permissions and read-only mode",
  );
} finally {
  await isolated.end();
  const cleanup = createPool();
  await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
  await cleanup.end();
}
