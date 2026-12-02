import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  planVocalLabelRecovery,
  applyVocalLabelRecovery,
  recoverVocalLabels,
} from "../../apps/server/dist/cli/recover-vocal-labels.js";
const url = "https://www.bilibili.com/video/BV1fpv6BaEHD/";
const video = (id = "a", label = "on") => ({
  id,
  songVersionId: "v",
  title: "Song",
  sourceTitle: "Song",
  sourcePartTitle: "",
  url,
  tagIds: [label, "custom"],
  priority: 5,
  resourceCheck: { cid: "22", status: "available" },
});
const library = () => ({
  tags: [
    { id: "on", name: "On Vocal", scope: "video" },
    { id: "off", name: "Off Vocal", scope: "video" },
    { id: "custom", name: "Keep", scope: "video" },
    { id: "vocal-unmarked", name: "未标注Vocal", scope: "video" },
  ],
  tracks: [{ id: "t", title: "Song", aliases: [], tagIds: [] }],
  versions: [{ id: "v", trackId: "t", displayName: "", tagIds: [] }],
  videos: [
    {
      ...video("a", "vocal-unmarked"),
      sourcePartTitle: "Song",
      note: "Keep note",
    },
  ],
});
const reference = () => ({
  observedAt: "2026-10-22T02:31:07+08:00",
  sourceBackup: "fixture.dump.enc",
  videos: [video()],
});
const activity = (before, after, fields = []) => ({
  created_at: "2026-10-22T10:00:00+08:00",
  action: "library.edit",
  details: {
    changes: [
      {
        group: "videos",
        id: "a",
        type: "update",
        fields: [
          ...fields,
          {
            field: "tagIds",
            before: { value: before },
            after: { value: after },
          },
        ],
      },
    ],
  },
});
test("recovery restores a baselining loss without changing other resource or library data", () => {
  const data = library(),
    before = structuredClone(data),
    plan = planVocalLabelRecovery(data, reference());
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.counts.on, 1);
  const restored = applyVocalLabelRecovery(data, plan.rows);
  assert.deepEqual(data, before);
  before.videos[0].tagIds = ["custom", "on"];
  assert.deepEqual(restored, before);
  assert.equal(planVocalLabelRecovery(restored, reference()).rows.length, 0);
});
test("all saved vocal states including pending confirmation can be recovered", () => {
  for (const label of ["on", "off", "vocal-pending-confirmation"]) {
    const ref = reference();
    ref.videos[0].tagIds = [label, "custom"];
    const restored = applyVocalLabelRecovery(
      library(),
      planVocalLabelRecovery(library(), ref).rows,
    );
    assert(restored.videos[0].tagIds.includes(label));
    assert(!restored.videos[0].tagIds.includes("vocal-unmarked"));
    assert(restored.tags.some((t) => t.id === label));
  }
});
test("real title and known part title changes are excluded even when CID is unchanged", () => {
  const data = library(),
    ref = reference();
  data.videos[0].sourceTitle = "New title";
  assert.deepEqual(planVocalLabelRecovery(data, ref).skipped, [
    { id: "a", reason: "title-changed" },
  ]);
  data.videos[0].sourceTitle = "Song";
  ref.videos[0].sourcePartTitle = "On Vocal";
  assert.deepEqual(planVocalLabelRecovery(data, ref).skipped, [
    { id: "a", reason: "title-changed" },
  ]);
});
test("replaced audio, changed URL and uncertain page moves are excluded", () => {
  for (const [patch, reason] of [
    [{ resourceCheck: { cid: "33" } }, "cid-changed"],
    [{ url: "https://www.bilibili.com/video/BV1fpv6BaEHA/" }, "url-changed"],
  ]) {
    const data = library();
    Object.assign(data.videos[0], patch);
    assert.deepEqual(planVocalLabelRecovery(data, reference()).skipped, [
      { id: "a", reason },
    ]);
  }
  const data = library(),
    ref = reference();
  delete ref.videos[0].resourceCheck;
  data.videos[0].url += "?p=2";
  assert.deepEqual(planVocalLabelRecovery(data, ref).skipped, [
    { id: "a", reason: "page-changed" },
  ]);
  ref.videos[0].resourceCheck = { cid: "22" };
  assert.equal(planVocalLabelRecovery(data, ref).rows.length, 1);
});
test("later intentional vocal changes and clears supersede backup labels", () => {
  for (const after of [[], ["vocal-unmarked"]])
    assert.equal(
      planVocalLabelRecovery(library(), reference(), [activity(["on"], after)])
        .rows.length,
      0,
    );
  const plan = planVocalLabelRecovery(library(), reference(), [
    activity(["on"], ["off"]),
  ]);
  assert.deepEqual(plan.rows[0].sourceTags, ["off"]);
  const unchangedVocal = activity(
    ["vocal-unmarked"],
    ["vocal-unmarked", "custom"],
  );
  assert.deepEqual(
    planVocalLabelRecovery(library(), reference(), [unchangedVocal]).rows[0]
      .sourceTags,
    ["on"],
  );
});
test("later audio classifier decisions supersede backup labels", () => {
  const audits = [
    {
      created_at: "2026-10-22T10:00:00+08:00",
      action: "vocal.label",
      details: { videoId: "a", label: "review" },
    },
  ];
  assert.deepEqual(
    planVocalLabelRecovery(library(), reference(), audits).rows[0].sourceTags,
    ["vocal-pending-confirmation"],
  );
});
test("later title edit followed by an explicit vocal decision uses that title", () => {
  const data = library();
  data.videos[0].sourceTitle = "New title";
  const audit = activity(
    ["on"],
    ["off"],
    [
      {
        field: "sourceTitle",
        before: { value: "Song" },
        after: { value: "New title" },
      },
    ],
  );
  assert.deepEqual(
    planVocalLabelRecovery(data, reference(), [audit]).rows[0].sourceTags,
    ["off"],
  );
});
test("deleted resources stay deleted and post-snapshot resources require recorded evidence", () => {
  const data = library();
  data.videos = [];
  assert.deepEqual(planVocalLabelRecovery(data, reference()).skipped, [
    { id: "a", reason: "deleted" },
  ]);
  data.videos = [
    { ...video("new", "vocal-unmarked"), sourcePartTitle: "Song" },
  ];
  assert.equal(planVocalLabelRecovery(data, reference()).rows.length, 0);
  const add = {
    created_at: "2026-10-22T10:00:00+08:00",
    action: "library.edit",
    details: {
      changes: [
        { group: "videos", id: "new", type: "add", after: video("new", "off") },
      ],
    },
  };
  assert.equal(planVocalLabelRecovery(data, reference(), [add]).counts.off, 1);
});
test("unavailable resources retain their status and do not regain removed vocal tags", () => {
  for (const patch of [
    { available: false },
    { resourceCheck: { status: "unavailable" } },
    { tagIds: ["resource-unavailable"] },
  ]) {
    const data = library();
    Object.assign(data.videos[0], patch);
    assert.deepEqual(planVocalLabelRecovery(data, reference()).skipped, [
      { id: "a", reason: "unavailable" },
    ]);
  }
});
test("apply refuses stale targets instead of replacing newer tags or audio identities", () => {
  const data = library(),
    rows = planVocalLabelRecovery(data, reference()).rows;
  for (const patch of [
    { tagIds: ["off"] },
    { url: url + "?p=3" },
    { resourceCheck: { cid: "99" } },
    { available: false },
  ]) {
    const edited = structuredClone(data);
    Object.assign(edited.videos[0], patch);
    assert.throws(
      () => applyVocalLabelRecovery(edited, rows),
      /target changed/,
    );
  }
});
function poolFixture() {
  const queries = [],
    current = { data: library(), version: "baseline" };
  const client = {
    release() {},
    async query(sql) {
      queries.push(sql);
      if (/^SELECT data,\s*version\b/i.test(sql)) return { rows: [current] };
      if (sql.startsWith("SELECT id,created_at")) return { rows: [] };
      if (sql.startsWith("UPDATE library_state"))
        return { rows: [{ version: "saved" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  };
  return { pool: { connect: async () => client }, client, queries, current };
}
test("reviewed recovery backs up the locked snapshot and saves history and audit in one transaction", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "atlas-vocal-recovery-"),
    ),
    planFile = path.join(directory, "plan.json"),
    fixture = poolFixture();
  try {
    const dry = await recoverVocalLabels(fixture.pool, {
      reference: reference(),
      planFile,
    });
    assert.equal(dry.applied, false);
    assert(!fixture.queries.some((q) => q.startsWith("UPDATE library_state")));
    fixture.queries.length = 0;
    const result = await recoverVocalLabels(fixture.pool, {
      reference: reference(),
      planFile,
      apply: true,
      backupDirectory: directory,
    });
    assert.equal(result.changed, 1);
    assert.equal(result.applied, true);
    assert.deepEqual(
      JSON.parse(await readFile(result.backup, "utf8")).data,
      fixture.current.data,
    );
    if (process.platform !== "win32")
      assert.equal((await stat(result.backup)).mode & 0o777, 0o600);
    assert(fixture.queries.some((q) => q.includes("FOR UPDATE")));
    assert(
      fixture.queries.some((q) => q.startsWith("INSERT INTO library_history")),
    );
    assert(
      fixture.queries.some((q) => q.startsWith("INSERT INTO account_activity")),
    );
    assert.equal(fixture.queries.at(-1), "COMMIT");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("changed review plan aborts without updating the database", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "atlas-vocal-recovery-"),
    ),
    planFile = path.join(directory, "plan.json"),
    fixture = poolFixture();
  try {
    await writeFile(planFile, JSON.stringify({ digest: "stale" }));
    await assert.rejects(
      recoverVocalLabels(fixture.pool, {
        reference: reference(),
        planFile,
        apply: true,
        backupDirectory: directory,
      }),
      /plan changed/,
    );
    assert(!fixture.queries.some((q) => q.startsWith("UPDATE")));
    assert.equal(fixture.queries.at(-1), "ROLLBACK");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("failure while recording recovery rolls back the library update", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "atlas-vocal-recovery-"),
    ),
    planFile = path.join(directory, "plan.json"),
    fixture = poolFixture();
  try {
    await recoverVocalLabels(fixture.pool, {
      reference: reference(),
      planFile,
    });
    fixture.queries.length = 0;
    const query = fixture.client.query.bind(fixture.client);
    fixture.client.query = async (sql) => {
      if (sql.startsWith("INSERT INTO account_activity"))
        throw Error("audit failure");
      return query(sql);
    };
    await assert.rejects(
      recoverVocalLabels(fixture.pool, {
        reference: reference(),
        planFile,
        apply: true,
        backupDirectory: directory,
      }),
      /audit failure/,
    );
    assert.equal(fixture.queries.at(-1), "ROLLBACK");
    assert(!fixture.queries.includes("COMMIT"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
