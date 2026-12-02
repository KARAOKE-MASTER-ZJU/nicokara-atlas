import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  planImportReviewReprocessing,
  reprocessImportReviews,
} from "../dist/cli/reprocess-import-reviews.js";

const ids = ["BV1fpv6BaEHD", "BV1qs411Z7KX", "BV11brvByEZM"];
async function cleanup(directory) {
  for (const file of await readdir(directory))
    await unlink(path.join(directory, file));
  await rmdir(directory);
}
function review(index, title, extra = {}) {
  const part = { page: 1, part: title, duration: 120 };
  return {
    id: ids[index] + "#1",
    job_id: "job",
    status: "pending",
    payload: {
      item: { bvid: ids[index], title, parts: [part] },
      part,
      partCount: 1,
      candidateIds: ["re"],
      reason: "fuzzy",
    },
    ...extra,
  };
}
function library() {
  return {
    tags: [],
    tracks: [
      { id: "alpha", title: "Song Alpha", aliases: [], tagIds: [] },
      { id: "re", title: "RE:", aliases: [], tagIds: [] },
    ],
    versions: [
      { id: "singer", trackId: "alpha", displayName: "Singer", tagIds: [] },
    ],
    videos: [],
  };
}
const known = "【ニコカラ】「Song Alpha」 Off Vocal";
const unknown = "【卡拉OK】22/7「11人が集まった理由-Off Vocal-」 Hi-Res 96/24";
function fixture() {
  const store = {
    data: library(),
    version: "v1",
    reviews: [review(0, known), review(1, unknown)],
    audit: [],
    history: [],
  };
  let snapshot;
  const query = async (sql, values = []) => {
    const result = (rows) => ({ rows: structuredClone(rows) });
    if (sql === "BEGIN") {
      snapshot = structuredClone(store);
      return result([]);
    }
    if (sql === "ROLLBACK") {
      Object.assign(store, snapshot);
      return result([]);
    }
    if (sql === "COMMIT" || sql.startsWith("SET ")) return result([]);
    if (sql.startsWith("SELECT r.*"))
      return result(store.reviews.filter((r) => r.status === "pending"));
    if (sql.startsWith("SELECT data,version"))
      return result([{ data: store.data, version: store.version }]);
    if (sql.startsWith("INSERT INTO library_history")) {
      store.history.push(values);
      return result([]);
    }
    if (sql.startsWith("UPDATE library_state")) {
      store.data = structuredClone(values[0]);
      store.version = values[1];
      return result([]);
    }
    if (sql.startsWith("UPDATE resource_import_reviews")) {
      const row = store.reviews.find(
        (r) => r.id === values[0] && r.status === values[4],
      );
      if (!row) return result([]);
      row.status = values[1];
      row.track_id = values[2];
      row.payload = JSON.parse(values[3]);
      return result([{ id: row.id }]);
    }
    if (sql.startsWith("INSERT INTO account_activity")) {
      store.audit.push(values);
      return result([]);
    }
    throw Error("Unexpected SQL: " + sql);
  };
  const pool = {
    connect: async () => ({
      query: (...args) => pool.query(...args),
      release() {},
    }),
    query,
  };
  return { store, pool };
}

test("reprocessing removes stale short-name candidates and preserves version ambiguity", () => {
  const data = library(),
    rows = [review(0, known), review(1, unknown)];
  const decisions = planImportReviewReprocessing(data, rows);
  assert.equal(decisions[0].action, "match");
  assert.equal(decisions[0].versionId, "singer");
  assert.equal(decisions[1].action, "unclassified");
  assert.deepEqual(decisions[1].candidateIds, []);
  data.versions.push({
    id: "other",
    trackId: "alpha",
    displayName: "Other singer",
  });
  assert.equal(
    planImportReviewReprocessing(data, rows)[0].reason,
    "ambiguous-version",
  );
  assert.equal(planImportReviewReprocessing(data, rows)[0].action, "pending");
});

test("legacy single-page payload requires a complete directory and changed pages are not applied", () => {
  const data = library(),
    row = review(0, known);
  delete row.payload.partCount;
  assert.equal(
    planImportReviewReprocessing(data, [row])[0].reason,
    "incomplete-directory",
  );
  const directory = { ...row.payload.item, metadataComplete: true };
  assert.equal(
    planImportReviewReprocessing(data, [row], [directory])[0].action,
    "match",
  );
  assert.equal(
    planImportReviewReprocessing(
      data,
      [row],
      [{ ...directory, metadataComplete: false }],
    )[0].reason,
    "incomplete-directory",
  );
  assert.equal(
    planImportReviewReprocessing(
      data,
      [row],
      [{ ...directory, parts: [{ page: 1, part: "Changed" }] }],
    )[0].reason,
    "changed-part",
  );
  const part = { page: 1, part: "Off Vocal", duration: 120 };
  const large = {
    ...directory,
    title: "【ニコカラ】合集",
    parts: Array.from({ length: 20 }, (_, i) => ({
      page: i + 1,
      part: "Off Vocal",
    })),
  };
  const collection = {
    ...row,
    payload: { item: { ...large, parts: [part] }, part, candidateIds: [] },
  };
  assert.equal(
    planImportReviewReprocessing(data, [collection], [large])[0].action,
    "unclassified",
  );
});

test("a different existing association and fuzzy-only suggestions remain pending", () => {
  const data = library();
  data.versions.push({ id: "re-version", trackId: "re", displayName: "Other" });
  data.videos.push({
    id: "existing",
    url: "https://www.bilibili.com/video/" + ids[0] + "/",
    songVersionId: "re-version",
  });
  assert.equal(
    planImportReviewReprocessing(data, [review(0, known)])[0].reason,
    "existing-association",
  );
  const fuzzy = planImportReviewReprocessing(library(), [
    review(1, "【ニコカラ】「Song Alpa」"),
  ])[0];
  assert.equal(fuzzy.action, "pending");
  assert.equal(fuzzy.reason, "fuzzy");
  assert.deepEqual(fuzzy.candidateIds, ["alpha"]);
});

test("dry run is read-only; apply backs up once, keeps resource audit tags, and is idempotent", async () => {
  const { pool, store } = fixture(),
    before = structuredClone(store),
    directory = await mkdtemp(path.join(tmpdir(), "atlas-review-reprocess-"));
  try {
    const preview = await reprocessImportReviews(pool, {
      backupDirectory: directory,
    });
    assert.deepEqual(store, before);
    assert.deepEqual(await readdir(directory), []);
    assert.equal(preview.matched, 1);
    assert.equal(preview.unclassified, 1);
    const applied = await reprocessImportReviews(pool, {
      apply: true,
      expectedToken: preview.token,
      backupDirectory: directory,
    });
    assert.equal(applied.added, 2);
    assert.equal(applied.remaining, 0);
    assert.equal(store.history.length, 1);
    assert.equal(store.audit.length, 2);
    assert.deepEqual(
      JSON.parse(await readFile(applied.backup, "utf8")).library.data,
      before.data,
    );
    assert.ok(store.reviews.every((r) => r.status === "resolved"));
    assert.ok(
      store.data.videos.every((v) => v.tagIds.includes("pending-review")),
    );
    const next = await reprocessImportReviews(pool);
    const repeated = await reprocessImportReviews(pool, {
      apply: true,
      expectedToken: next.token,
      backupDirectory: directory,
    });
    assert.equal(repeated.pendingBefore, 0);
    assert.equal(store.data.videos.length, 2);
    assert.equal((await readdir(directory)).length, 1);
  } finally {
    await cleanup(directory);
  }
});

test("stale preview is rejected before writes or backups, preserving concurrent manual decisions", async () => {
  const { pool, store } = fixture(),
    preview = await reprocessImportReviews(pool);
  store.reviews[0].status = "resolved";
  const before = structuredClone(store);
  await assert.rejects(
    reprocessImportReviews(pool, { apply: true, expectedToken: preview.token }),
    /plan changed/,
  );
  assert.deepEqual(store, before);
  await assert.rejects(
    reprocessImportReviews(pool, { apply: true }),
    /requires the token/,
  );
});

test("a failed review update rolls back library, review status, history and activity together", async () => {
  const { pool, store } = fixture(),
    preview = await reprocessImportReviews(pool),
    before = structuredClone(store);
  const directory = await mkdtemp(
    path.join(tmpdir(), "atlas-review-reprocess-"),
  );
  const query = pool.query;
  pool.query = (sql, values) => {
    if (sql.startsWith("UPDATE resource_import_reviews"))
      throw Error("simulated failure");
    return query(sql, values);
  };
  try {
    await assert.rejects(
      reprocessImportReviews(pool, {
        apply: true,
        expectedToken: preview.token,
        backupDirectory: directory,
      }),
      /simulated failure/,
    );
    assert.deepEqual(store, before);
  } finally {
    await cleanup(directory);
  }
});
