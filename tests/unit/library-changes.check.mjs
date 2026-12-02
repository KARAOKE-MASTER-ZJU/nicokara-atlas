import test from "node:test";
import assert from "node:assert/strict";
import * as api from "@atlas/shared/rules/library-changes";
import { saveLibraryChanges } from "#atlas-server/dist/domains/library/service.js";
const clone = structuredClone;
const library = () => ({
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
});

test("different records and different fields on the same song merge without touching remote resources", () => {
  const base = library(),
    local = clone(base),
    remote = clone(base);
  local.tracks[0].title = "Local title";
  remote.tracks[0].note = "Remote note";
  remote.videos.push({ ...remote.videos[0], id: "new" });
  const patch = api.diff(base, local);
  assert.equal(patch.length, 1);
  assert.equal(patch[0].fields.length, 1);
  const merged = api.apply(remote, patch);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.data.tracks[0].title, "Local title");
  assert.equal(merged.data.tracks[0].note, "Remote note");
  assert.equal(merged.data.videos.length, 2);
});

test("same field differs => conflict; identical changes and lost-response retries are idempotent", () => {
  const base = library(),
    local = clone(base),
    remote = clone(base);
  local.tracks[0].title = "Local";
  remote.tracks[0].title = "Remote";
  const patch = api.diff(base, local),
    merged = api.apply(remote, patch);
  assert.equal(merged.conflicts[0].field, "title");
  assert.equal(merged.data.tracks[0].title, "Remote");
  assert.equal(api.apply(local, patch).conflicts.length, 0);
});

test("delete/edit, edit/delete and conflicting ID reuse remain protected", () => {
  const base = library(),
    deleted = clone(base),
    remote = clone(base);
  deleted.videos = [];
  remote.videos[0].title = "Edited";
  assert.equal(api.apply(remote, api.diff(base, deleted)).conflicts.length, 1);
  assert.equal(api.apply(deleted, api.diff(base, remote)).conflicts.length, 1);
  const added = clone(base);
  added.videos.push({ ...base.videos[0], id: "new" });
  const reused = clone(added);
  reused.videos[1].title = "Other";
  assert.equal(api.apply(reused, api.diff(base, added)).conflicts.length, 1);
  assert.equal(api.apply(deleted, api.diff(base, deleted)).conflicts.length, 0);
});

test("absence, null and empty values remain distinct; unsafe or repeated field changes are rejected", () => {
  const base = library(),
    local = clone(base);
  local.tracks[0].note = null;
  let result = api.apply(base, api.diff(base, local));
  assert.equal(result.data.tracks[0].note, null);
  const cleared = clone(local);
  delete cleared.tracks[0].note;
  result = api.apply(local, api.diff(local, cleared));
  assert.equal(Object.hasOwn(result.data.tracks[0], "note"), false);
  assert.throws(
    () =>
      api.apply(base, [
        {
          group: "tracks",
          id: "t",
          type: "update",
          fields: [{ field: "__proto__", before: {}, after: { value: {} } }],
        },
      ]),
    /无效/,
  );
});

test("server rejects parent deletion if a concurrent child resource would be orphaned and rolls back", async () => {
  const base = library(),
    local = clone(base),
    remote = clone(base);
  local.videos = [];
  local.versions = [];
  local.tracks = [];
  remote.videos.push({ ...base.videos[0], id: "concurrent" });
  let rolledBack = false,
    updated = false;
  const pool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.startsWith("SELECT data"))
          return { rows: [{ data: remote, version: "v2" }] };
        if (sql === "ROLLBACK") rolledBack = true;
        if (sql.startsWith("UPDATE")) updated = true;
        return { rows: [] };
      },
      release() {},
    }),
  };
  await assert.rejects(
    saveLibraryChanges(pool, api.diff(base, local)),
    (error) =>
      error.code === "LIBRARY_CONFLICT" &&
      error.conflicts[0].group === "relations",
  );
  assert.equal(rolledBack, true);
  assert.equal(updated, false);
});

test("server-managed status and uploader tags do not cause false conflicts or duplicate-add failures", () => {
  const base = library();
  base.tags.push({ id: "unrecorded", name: "未收录", scope: "track" });
  base.tracks[0].tagIds = ["unrecorded"];
  const local = clone(base);
  local.tracks[0].tagIds.push("on");
  const remote = clone(base);
  remote.tracks[0].tagIds = [];
  const merged = api.apply(remote, api.diff(base, local));
  assert.equal(merged.conflicts.length, 0);
  assert.deepEqual(clone(merged.data.tracks[0].tagIds), ["on"]);
  const add = clone(base);
  add.videos.push({ ...base.videos[0], id: "new" });
  const normalized = clone(add);
  normalized.videos[1].reviewEligible = true;
  assert.equal(api.apply(normalized, api.diff(base, add)).conflicts.length, 0);
  const reordered = clone(base);
  reordered.videos[0].tagIds = ["on", "uploader-1"];
  reordered.videos[0].reviewEligible = true;
  assert.equal(api.diff(base, reordered).length, 0);
});

test("compact transport reproduces derived server fields, background additions and deletions", () => {
  const base = library(),
    remote = clone(base);
  remote.tracks[0].note = "Changed";
  remote.videos[0].reviewEligible = true;
  remote.videos.push({ ...remote.videos[0], id: "new" });
  remote.tags.push({ id: "uploader-1", name: "UP", scope: "video" });
  remote.videos[1].tagIds.push("uploader-1");
  const result = api.applyDelta(base, api.delta(base, remote));
  assert.deepEqual(clone(result), remote);
  const deleted = clone(remote);
  deleted.videos.splice(0, 1);
  assert.deepEqual(
    clone(api.applyDelta(remote, api.delta(remote, deleted))),
    deleted,
  );
});

test("manual uploader and status label metadata produces updates rather than duplicate adds", () => {
  const base = library();
  base.tags.push(
    { id: "uploader-123", name: "Original", scope: "video" },
    { id: "unrecorded", name: "未收录", scope: "track" },
  );
  const local = clone(base);
  for (const tag of local.tags.filter(
    (t) => t.id === "uploader-123" || t.id === "unrecorded",
  )) {
    tag.name = "Edited";
    tag.userEdited = true;
    tag.sidebarScope = tag.scope === "video" ? "resource" : "song";
    tag.sidebarGroup = "手动分组";
    tag.sidebarOrder = 0;
  }
  const changes = api.diff(base, local);
  assert.equal(changes.length, 2);
  assert.ok(changes.every((c) => c.type === "update"));
  const merged = api.apply(base, changes);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(
    merged.data.tags.find((t) => t.id === "uploader-123").name,
    "Edited",
  );
});
