import test from "node:test";
import assert from "node:assert/strict";
import {
  createImportJob,
  importItem,
} from "../../dist/modules/resources/imports/source.js";
import {
  listImportReviews,
  resolveImportReview,
} from "../../dist/modules/resources/imports/reviews.js";
import { appendImportPart } from "../../dist/modules/resources/imports/parts.js";
import {
  createManualImportJob,
  importManualItem,
} from "../../dist/modules/resources/imports/manual.js";
import { runImportJob } from "../../dist/modules/resources/imports/runner.js";
import { readImportRequest } from "../../dist/modules/resources/imports/lookup.js";
import { createResourceJob } from "../../dist/modules/resources/search/submit.js";
import { appendSearchResources } from "../../dist/modules/resources/search/attribution.js";
import { startResourceJobRunner } from "../../dist/modules/resources/queue/runner.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { bilibili } from "../../dist/infra/bilibili/runtime.js";
import {
  importSourceKey,
  importItemFingerprint,
} from "../../dist/modules/resources/imports/runner.js";
import { createBilibiliClient } from "@atlas/bilibili";

const { readSourcePage } = createBilibiliClient();

const clone = structuredClone;
test("UP subscriptions filter ordinary uploads, accept karaoke tags and discover new videos on later runs", async () => {
  const { pool, store } = fixture(),
    details = [];
  const ordinary = {
    ...video("BV0000000001", "Song Alpha"),
    parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
  };
  const tagged = {
    ...video("BV0000000002", "Song Alpha"),
    tags: ["ニコカラ"],
    parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
  };
  const later = {
    ...video("BV0000000003", "Song Alpha"),
    parts: [
      { page: 1, part: "【ニコカラ】Song Alpha", duration: 120 },
      { page: 2, part: "幕后花絮", duration: 120 },
    ],
  };
  const byId = new Map(
    [ordinary, tagged, later].map((item) => [item.bvid, item]),
  );
  const run = async (input, pages) => {
    const created = await createImportJob(pool, { input });
    store.jobs.get(created.id).status = "running";
    await runImportJob(pool, clone(store.jobs.get(created.id)), {
      wait: async () => {},
      read: async (query) => {
        if (query.type === "source") {
          assert.equal(query.input.kind, "uploader");
          const page = query.input.page;
          return {
            items: pages[page - 1].map((item) => ({
              bvid: item.bvid,
              title: item.title,
            })),
            finished: page === pages.length,
            total: pages.flat().length,
          };
        }
        assert.equal(query.input.bulk, true);
        const id = query.input.url.match(/BV[0-9A-Za-z]{10}/)[0];
        details.push(id);
        return { item: byId.get(id) };
      },
    });
    return store.jobs.get(created.id);
  };
  const first = await run("123", [[ordinary, tagged]]);
  assert.equal(first.status, "completed");
  assert.equal(first.added, 1);
  assert.equal(first.filtered, 1);
  assert.equal(store.reviews.size, 0);
  const second = await run("https://space.bilibili.com/123/upload/video", [
    [ordinary, tagged],
    [later],
  ]);
  assert.equal(second.status, "completed");
  assert.equal(second.skipped, 2);
  assert.equal(second.added, 1);
  assert.equal(second.filtered, 1);
  assert.deepEqual(details, [ordinary.bvid, tagged.bvid, later.bvid]);
  assert.equal(store.library.videos.length, 2);
  assert(
    !store.library.videos.some(
      (item) => item.url.includes(ordinary.bvid) || item.url.includes("?p=2"),
    ),
  );
  const repeat = await run("123", [[later, ordinary, tagged]]);
  assert.equal(repeat.skipped, 3);
  assert.equal(repeat.added, 0);
  assert.equal(details.length, 3);
});
test("source imports use the complete directory to omit single-page captions and retain multipart captions", () => {
  for (const [parts, expected] of [
    [[{ page: 1, part: "Song Alpha" }], "Video title"],
    [[{ page: 1, part: "Video title" }], "Video title"],
    [
      [
        { page: 1, part: "Off Vocal" },
        { page: 2, part: "On Vocal" },
      ],
      "Video title / Off Vocal",
    ],
    [
      [
        { page: 1, part: "" },
        { page: 2, part: "On Vocal" },
      ],
      "Video title / P1",
    ],
  ]) {
    const { store } = fixture();
    appendImportPart(
      store.library,
      { bvid: "BV1fpv6BaEHD", title: "Video title", parts },
      parts[0],
      "a",
      "v",
    );
    assert.equal(store.library.videos[0].title, expected);
    assert.equal(store.library.videos[0].sourcePartTitle, parts[0].part);
  }
});
test("collection checkpoints skip unchanged videos across jobs but still scan later pages for new items", async () => {
  const { pool, store } = fixture(),
    source = {
      kind: "favorite",
      input: "https://space.bilibili.com/123/favlist?fid=456",
    };
  const first = { bvid: "BV1fpv6BaEHD", title: "Old" },
    second = { bvid: "BV1qs411Z7KX", title: "New" };
  const details = [];
  const run = async (pages) => {
    const created = await createImportJob(pool, source);
    store.jobs.get(created.id).status = "running";
    await runImportJob(pool, clone(store.jobs.get(created.id)), {
      wait: async () => {},
      read: async (query) => {
        if (query.type === "source") {
          const n = query.input.page;
          return {
            items: pages[n - 1],
            finished: n === pages.length,
            total: pages.flat().length,
          };
        }
        const bvid = query.input.url.match(/BV[0-9A-Za-z]{10}/)[0];
        details.push(bvid);
        return {
          item: {
            ...video(bvid, "【ニコカラ】Song Alpha"),
            parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
          },
        };
      },
    });
    return store.jobs.get(created.id);
  };
  await run([[first]]);
  assert.equal(store.seen.size, 1);
  const result = await run([[first], [second]]);
  assert.deepEqual(details, ["BV1fpv6BaEHD", "BV1qs411Z7KX"]);
  assert.equal(result.skipped, 1);
  assert.equal(result.added, 1);
  const repeat = await run([[second, first]]);
  assert.equal(repeat.skipped, 2);
  assert.equal(repeat.added, 0);
  assert.equal(details.length, 2);
  const changed = await run([[{ ...first, title: "Changed" }]]);
  assert.equal(details.length, 3);
  assert.equal(changed.added, 0);
  assert.equal(store.library.videos.length, 2);
  assert.equal(
    importSourceKey(source),
    importSourceKey({
      ...source,
      input: "https://www.bilibili.com/medialist/detail/ml456",
    }),
  );
  assert.notEqual(
    importItemFingerprint(first),
    importItemFingerprint({ ...first, sourceSignature: "new parts" }),
  );
});
test("collection seen checkpoint rolls back with resources when progress commit fails", async () => {
  const { pool, store } = fixture();
  const created = await createImportJob(pool, {
    kind: "favorite",
    input: "https://www.bilibili.com/medialist/detail/ml456",
  });
  store.jobs.get(created.id).status = "running";
  const originalQuery = pool.query;
  let failed = false;
  pool.query = async (sql, values) => {
    if (!failed && sql.includes("completed=completed+1")) {
      failed = true;
      throw Error("commit failed");
    }
    return originalQuery(sql, values);
  };
  pool.connect = async () => ({ query: pool.query, release() {} });
  await runImportJob(pool, clone(store.jobs.get(created.id)), {
    wait: async () => {},
    read: async (query) =>
      query.type === "source"
        ? {
            items: [{ bvid: "BV1fpv6BaEHD", title: "Old" }],
            total: 1,
            finished: true,
          }
        : {
            item: {
              ...video("BV1fpv6BaEHD", "【ニコカラ】Song Alpha"),
              parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
            },
          },
  });
  assert.equal(store.seen.size, 0);
  assert.equal(store.library.videos.length, 0);
  assert.equal(store.jobs.get(created.id).status, "paused");
});
function fixture() {
  const store = {
    jobs: new Map(),
    reviews: new Map(),
    library: {
      tags: [],
      tracks: [{ id: "a", title: "Song Alpha", aliases: [], tagIds: [] }],
      versions: [{ id: "v", trackId: "a", displayName: "Singer", tagIds: [] }],
      videos: [],
    },
    version: "old",
    clock: 0,
  };
  store.seen = new Map();
  let snapshot;
  const query = async (sql, values = []) => {
    const job = store.jobs.get(values[0]);
    const rows = (value) => ({ rows: clone(value) });
    if (sql.startsWith("SELECT fingerprint FROM resource_import_seen"))
      return rows(
        store.seen.has(values[0] + "|" + values[1])
          ? [{ fingerprint: store.seen.get(values[0] + "|" + values[1]) }]
          : [],
      );
    if (sql.startsWith("INSERT INTO resource_import_seen")) {
      store.seen.set(values[0] + "|" + values[1], values[2]);
      return rows([]);
    }
    if (sql === "BEGIN") {
      snapshot = clone(store);
      return rows([]);
    }
    if (sql === "COMMIT") {
      snapshot = null;
      return rows([]);
    }
    if (sql === "ROLLBACK") {
      Object.assign(store, snapshot);
      return rows([]);
    }
    if (sql.includes("try_advisory")) return rows([{ locked: true }]);
    if (sql.includes("advisory_")) return rows([]);
    if (sql.startsWith("SELECT * FROM resource_search_jobs")) {
      if (sql.includes("job_type="))
        return rows(
          [...store.jobs.values()]
            .filter(
              (j) =>
                j.job_type === "import" &&
                JSON.stringify(j.source) ===
                  JSON.stringify(JSON.parse(values[0])) &&
                ["running", "paused", "queued"].includes(j.status),
            )
            .slice(0, 1),
        );
      if (sql.includes("WHERE id=")) return rows(job ? [job] : []);
      const active = [...store.jobs.values()]
        .filter((j) => ["running", "paused", "queued"].includes(j.status))
        .sort(
          (a, b) =>
            Number(a.status === "queued") - Number(b.status === "queued") ||
            a.created_at - b.created_at,
        );
      return rows(sql.includes("LIMIT 1") ? active.slice(0, 1) : active);
    }
    if (sql.startsWith("SELECT status FROM resource_search_jobs"))
      return rows(job ? [{ status: job.status }] : []);
    if (sql.startsWith("INSERT INTO resource_search_jobs")) {
      const importing = sql.includes("'import'");
      const created = {
        id: values[0],
        status: "queued",
        job_type: importing ? "import" : "search",
        track_ids: importing ? [] : JSON.parse(values[1]),
        source: importing ? JSON.parse(values[1]) : null,
        cursor: importing ? JSON.parse(values[2]) : {},
        total: importing ? values[3] : null,
        completed: 0,
        added: 0,
        pending: 0,
        filtered: 0,
        failures: [],
        created_at: ++store.clock,
      };
      store.jobs.set(created.id, created);
      return rows([created]);
    }
    if (sql.startsWith("UPDATE resource_search_jobs")) {
      if (sql.includes("SET elapsed_seconds=")) return rows([]);
      if (sql.includes("SET pending=pending+")) {
        job.pending = (job.pending || 0) + values[1];
        job.attribution_counts = JSON.parse(values[2]);
        return rows([]);
      }
      if (sql.includes("SET added=added+")) {
        job.added += values[1];
        return rows([]);
      }
      if (sql.includes("SET skipped=")) {
        job.skipped = (job.skipped || 0) + 1;
        return rows([]);
      }
      if (sql.includes("SET status='running'")) {
        job.status = "running";
        return rows([{ id: job.id }]);
      }
      if (sql.includes("SET status='completed'")) {
        job.status = "completed";
        job.failures = [];
        return rows([]);
      }
      if (sql.includes("SET status='paused'")) {
        job.status = "paused";
        job.retry_not_before = values[1];
        job.failures = JSON.parse(values[2]);
        return rows([]);
      }
      if (sql.includes("SET status='failed'")) {
        if (job.status === "running") {
          job.status = "failed";
          job.retry_not_before = null;
          job.current_title = null;
          job.failures = JSON.parse(values[1]);
        }
        return rows([]);
      }
      if (sql.includes("SET cursor=")) {
        job.cursor = JSON.parse(values[1]);
        if (sql.includes("completed=completed+1")) {
          job.completed++;
          job.added += values[2];
          job.pending += values[3];
          job.filtered += values[4];
          job.failures = [];
        } else if (sql.includes("total=")) job.total = values[2];
        return rows([]);
      }
      if (sql.includes("SET track_ids=")) {
        job.track_ids = JSON.parse(values[1]);
        return rows([job]);
      }
      if (sql.includes("SET current_title=")) {
        job.current_title = values[1];
        return rows(job.status === "running" ? [{ id: job.id }] : []);
      }
      if (sql.includes("SET resource_track_ids=")) {
        job.resource_track_ids = JSON.parse(values[1]);
        return rows([]);
      }
      if (sql.includes("SET completed=") && sql.includes("|| $4::jsonb")) {
        job.completed = values[1];
        job.failures = JSON.parse(values[3]);
        job.retry_not_before = values[4];
        if (values[4]) job.status = "paused";
        return rows([]);
      }
      if (sql.includes("SET completed=")) {
        job.completed = values[1];
        job.added += values[2];
        return rows([]);
      }
    }
    if (sql.startsWith("SELECT version FROM library_state"))
      return rows([{ version: store.version }]);
    if (sql.startsWith("SELECT data"))
      return rows([{ data: store.library, version: store.version }]);
    if (sql.startsWith("INSERT INTO library_history")) return rows([]);
    if (sql.startsWith("UPDATE library_state")) {
      store.library = clone(values[0]);
      store.version = values[1];
      return rows([]);
    }
    if (sql.startsWith("SELECT count(*)"))
      return rows([
        {
          count: [...store.reviews.values()].filter(
            (r) => r.status === "pending",
          ).length,
        },
      ]);
    if (sql.startsWith("SELECT id FROM resource_import_reviews"))
      return rows(
        [...store.reviews.values()]
          .filter((r) => values[0].includes(r.id))
          .map((r) => ({ id: r.id })),
      );
    if (sql.startsWith("SELECT id,payload"))
      return rows(
        [...store.reviews.values()]
          .filter((r) => r.status === "pending")
          .slice(values[0], values[0] + 30),
      );
    if (
      sql.startsWith("SELECT status FROM resource_import_reviews") ||
      sql.startsWith("SELECT * FROM resource_import_reviews")
    )
      return rows(
        store.reviews.has(values[0]) ? [store.reviews.get(values[0])] : [],
      );
    if (sql.startsWith("INSERT INTO resource_import_reviews")) {
      const existing = store.reviews.get(values[0]);
      if (existing) {
        if (!values[3] || existing.status !== "resolved") return rows([]);
        Object.assign(existing, {
          job_id: values[1],
          payload: JSON.parse(values[2]),
          status: "pending",
          track_id: null,
        });
        return rows([{ id: existing.id }]);
      }
      store.reviews.set(values[0], {
        id: values[0],
        job_id: values[1],
        status: "pending",
        payload: JSON.parse(values[2]),
        created_at: ++store.clock,
      });
      return rows([{ id: values[0] }]);
    }
    if (sql.startsWith("UPDATE resource_import_reviews")) {
      const review = store.reviews.get(values[0]);
      review.status = values[1];
      review.track_id = values[2];
      return rows([]);
    }
    throw Error("Unexpected SQL: " + sql);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  return { store, pool };
}
const video = (bvid, title = "【ニコカラ】Song Alph") => ({
  bvid,
  title,
  author: "UP",
  uploaderId: "123",
  parts: [{ page: 1, part: "Song Alph", duration: 120 }],
});

test("deleted source stops after one request and does not schedule retries or mutate the library", async () => {
  const { pool, store } = fixture(),
    job = await createImportJob(pool, {
      kind: "season",
      input: "https://space.bilibili.com/123/lists/456?type=season",
    });
  store.jobs.get(job.id).status = "running";
  const before = clone(store.library);
  let requests = 0;
  const read = (query, signal) =>
    readImportRequest(query, signal, {
      wait: async () => {
        throw Error("must not retry deleted source");
      },
      lookup: ({ input }, signal) =>
        readSourcePage(
          { ...input, signal },
          {
            policy: { run: (op) => op() },
            fetcher: async () => {
              requests++;
              return Response.json({ code: -404, message: "啥都木有" });
            },
          },
        ),
    });
  await runImportJob(pool, clone(store.jobs.get(job.id)), { read });
  const failed = store.jobs.get(job.id);
  assert.equal(requests, 1);
  assert.equal(failed.status, "failed");
  assert.equal(failed.retry_not_before, null);
  assert.equal(failed.failures[0].code, "SOURCE_NOT_FOUND");
  assert.equal(failed.failures[0].attempts, 1);
  assert.equal(failed.completed, 0);
  assert.equal(failed.cursor.position, 0);
  assert.deepEqual(store.library, before);
});

test("automatic import does not turn a technical quality marker into a short-song review", async () => {
  const { pool, store } = fixture();
  store.library.tracks.push({
    id: "re",
    title: "RE:",
    aliases: [],
    tagIds: [],
  });
  const title =
    "【卡拉OK/拯救纯K】22/7「11人が集まった理由-Off Vocal-」 Hi-Res 96/24";
  const item = {
    ...video("BVquality", title),
    parts: [{ page: 1, part: title, duration: 120 }],
  };
  const counts = await importItem(
    pool,
    { version: "old", data: store.library },
    item,
    "import",
  );
  assert.equal(counts.pending, 0);
  assert.equal(store.reviews.size, 0);
  assert.equal(counts.added, 1);
  const version = store.library.versions.find(
    (v) => v.id === store.library.videos[0].songVersionId,
  );
  assert.equal(version.trackId, "unclassified-resources");
});

test("source jobs share the queue and search submissions never merge across an import task", async () => {
  const { pool, store } = fixture();
  store.library.tracks.push({
    id: "b",
    title: "Song Beta",
    tagIds: [],
    aliases: [],
  });
  const first = await createResourceJob(pool, ["a"]);
  const source = await createImportJob(pool, {
    input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
  });
  assert.equal(source.source.kind, "video");
  const second = await createResourceJob(pool, ["b"]);
  assert.deepEqual(store.jobs.get(first.id).track_ids, ["a"]);
  assert.deepEqual(store.jobs.get(second.id).track_ids, ["b"]);
  assert.ok(
    first.created_at < source.created_at &&
      source.created_at < second.created_at,
  );
  assert.equal(
    (
      await createImportJob(pool, {
        kind: "video",
        input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
      })
    ).id,
    source.id,
  );
  await assert.rejects(
    createImportJob(pool, {
      kind: "video",
      input: "https://evil.test/video/BV1fpv6BaEHD/",
    }),
    (e) => e.status === 400,
  );
});

test("partial search commits good pages and reviews, pauses current song, and respects earlier review choices", async () => {
  const { pool, store } = fixture(),
    original = bilibili.search;
  store.library.versions.push({
    id: "other",
    trackId: "a",
    displayName: "Other",
    tagIds: [],
  });
  const job = await createResourceJob(pool, ["a"]);
  const good = {
    ...video("BVgood", "【ニコカラ】Song Alpha - Singer"),
    parts: [{ page: 1, part: "On Vocal", duration: 180 }],
  };
  const ambiguous = {
    ...video("BVambiguous", "【ニコカラ】Song Alpha"),
    parts: [{ page: 1, part: "On Vocal", duration: 180 }],
  };
  store.reviews.set("BVignored#1", {
    id: "BVignored#1",
    status: "ignored",
    payload: {},
  });
  let partial = true;
  bilibili.search = async () => ({
    status: 200,
    body: {
      success: true,
      incomplete: partial,
      items: [
        good,
        ambiguous,
        { ...good, bvid: "BVignored" },
        ...(partial
          ? [{ bvid: "BVfailure", parts: [], metadataComplete: false }]
          : []),
      ],
    },
  });
  const timer = startResourceJobRunner(pool, {
    tickIntervalMs: 5,
    wait: async () => {},
    now: () => 1000,
  });
  const until = async (predicate) => {
    const deadline = Date.now() + 2000;
    while (!predicate() && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 5));
    assert.ok(predicate());
  };
  try {
    await until(() => store.jobs.get(job.id).status === "paused");
    const paused = store.jobs.get(job.id);
    assert.equal(paused.completed, 0);
    assert.equal(paused.added, 1);
    assert.equal(paused.pending, 1);
    assert.equal(store.library.videos.length, 1);
    assert.equal(
      store.reviews.get("BVambiguous#1").payload.reason,
      "ambiguous-version",
    );
    assert.equal(store.reviews.get("BVambiguous#1").payload.partCount, 1);
    assert.ok(
      store.library.tracks[0].tagIds.includes("pending-resource-search"),
    );
    partial = false;
    paused.status = "queued";
    paused.retry_not_before = null;
    await until(() => store.jobs.get(job.id).status === "completed");
    assert.equal(store.library.videos.length, 1);
    assert.equal(store.jobs.get(job.id).added, 1);
    assert.equal(store.jobs.get(job.id).pending, 1);
    assert.ok(
      !store.library.tracks[0].tagIds.includes("pending-resource-search"),
    );
    assert.equal(store.reviews.get("BVignored#1").status, "ignored");
  } finally {
    clearInterval(timer);
    bilibili.search = original;
  }
});

test("runner resumes the same video after exhaustion and reviews survive a fresh reader", async () => {
  const { pool, store } = fixture();
  const id = "import";
  store.jobs.set(id, {
    id,
    status: "running",
    job_type: "import",
    source: { kind: "uploader", input: "123" },
    cursor: {
      page: 1,
      position: 0,
      items: [{ bvid: "BV1fpv6BaEHD" }, { bvid: "BV1qs411Z7KX" }],
      finished: true,
    },
    completed: 0,
    added: 0,
    pending: 0,
    filtered: 0,
  });
  const calls = [];
  let fail = true;
  const read = (query, signal, options) =>
    readImportRequest(query, signal, {
      ...options,
      lookup: async ({ input }) => {
        const second = input.url.includes("BV1qs411Z7KX");
        calls.push(second ? "second" : "first");
        return second && fail
          ? { status: 502, body: { message: "temporary" } }
          : {
              status: 200,
              body: { item: video(second ? "BV1qs411Z7KX" : "BV1fpv6BaEHD") },
            };
      },
    });
  await runImportJob(pool, clone(store.jobs.get(id)), {
    read,
    wait: async () => {},
    now: () => 1000,
  });
  const paused = store.jobs.get(id);
  assert.equal(paused.status, "paused");
  assert.equal(paused.completed, 1);
  assert.equal(paused.cursor.position, 1);
  assert.equal(paused.retry_not_before, new Date(601000).toISOString());
  assert.deepEqual(calls, ["first", "second", "second", "second"]);
  const reloadedPool = { ...pool };
  assert.equal((await listImportReviews(reloadedPool)).total, 1);
  assert.equal(store.library.videos.length, 0);
  fail = false;
  paused.status = "running";
  await runImportJob(reloadedPool, clone(paused), {
    read,
    wait: async () => {},
  });
  assert.equal(store.jobs.get(id).status, "completed");
  assert.equal(store.jobs.get(id).completed, 2);
  assert.equal((await listImportReviews(reloadedPool)).total, 2);
  assert.equal(calls.filter((c) => c === "first").length, 1);
  const resolved = await resolveImportReview(pool, {
    id: "BV1fpv6BaEHD#1",
    action: "match",
    trackId: "a",
    versionId: "v",
  });
  assert.equal(resolved.added, 1);
  assert.equal(store.library.videos.length, 1);
  assert.equal(
    (
      await resolveImportReview(pool, {
        id: "BV1fpv6BaEHD#1",
        action: "match",
        trackId: "a",
      })
    ).added,
    0,
  );
  assert.equal((await listImportReviews(pool)).total, 1);
  await resolveImportReview(pool, { id: "BV1qs411Z7KX#1", action: "ignore" });
  assert.equal((await listImportReviews(pool)).total, 0);
});

test("manual unclassified selection is durable and invalid targets roll back the review", async () => {
  const { pool, store } = fixture();
  store.reviews.set("BV1fpv6BaEHD#1", {
    id: "BV1fpv6BaEHD#1",
    status: "pending",
    payload: {
      item: video("BV1fpv6BaEHD"),
      part: { page: 1, part: "Unknown", duration: 120 },
    },
  });
  await assert.rejects(
    resolveImportReview(pool, {
      id: "BV1fpv6BaEHD#1",
      action: "match",
      trackId: "deleted",
    }),
    (e) => e.status === 409,
  );
  assert.equal(store.reviews.get("BV1fpv6BaEHD#1").status, "pending");
  assert.equal(store.library.videos.length, 0);
  await resolveImportReview(pool, {
    id: "BV1fpv6BaEHD#1",
    action: "unclassified",
  });
  assert.equal(store.library.tracks.at(-1).title, "未归类");
  assert.equal(store.library.videos.length, 1);
  assert.equal(store.library.videos[0].duration, "2:00");
  assert.equal(store.reviews.get("BV1fpv6BaEHD#1").status, "resolved");
});

test("part naming takes precedence in song search and mismatched parts are excluded from review", async () => {
  const { store } = fixture();
  store.library.tracks.push({
    id: "b",
    title: "Song Beta",
    tagIds: [],
    aliases: [],
  });
  const item = {
    ...video("BV1fpv6BaEHD", "【ニコカラ】Song Alpha"),
    parts: [
      { page: 1, part: "Song Alpha", duration: "2:00" },
      { page: 2, part: "Song Beta", duration: "2:00" },
    ],
  };
  const merged = appendSearchResources(store.library, "a", [item]);
  assert.equal(merged.added, 1);
  assert.match(merged.data.videos[0].url, /p=1/);
  assert.equal(store.reviews.size, 0);
});

test("one runner serializes video import and resource search from the same persistent queue", async () => {
  const { pool, store } = fixture();
  const oldSearch = bilibili.search,
    oldCollection = bilibili.readCollection,
    calls = [];
  await createImportJob(pool, {
    kind: "video",
    input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
  });
  await createResourceJob(pool, ["a"]);
  bilibili.readCollection = async () => {
    calls.push("collection");
    return {
      status: 200,
      body: {
        item: {
          ...video("BV1fpv6BaEHD", "【ニコカラ】Song Alpha"),
          parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
        },
      },
    };
  };
  bilibili.search = async () => {
    calls.push("search");
    return {
      status: 200,
      body: { success: true, items: [video("BV1abcde1234")] },
    };
  };
  const timer = startResourceJobRunner(pool, {
    tickIntervalMs: 5,
    wait: async () => {},
  });
  try {
    const deadline = Date.now() + 1000;
    while (
      [...store.jobs.values()].some((j) => j.status !== "completed") &&
      Date.now() < deadline
    )
      await new Promise((r) => setTimeout(r, 5));
    assert.ok([...store.jobs.values()].every((j) => j.status === "completed"));
    assert.deepEqual(calls, ["collection", "search"]);
    assert.equal(store.reviews.size, 0);
  } finally {
    clearInterval(timer);
    bilibili.search = oldSearch;
    bilibili.readCollection = oldCollection;
  }
});

test("source submission and manual resolutions enforce the existing server write authorization", async () => {
  const { pool } = fixture();
  const api = createTestApp(pool, { allowPublicEdit: false });
  for (const [path, body] of [
    [
      "/api/resource-jobs",
      {
        source: {
          kind: "video",
          input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
        },
      },
    ],
    ["/api/import-reviews", { id: "BV1fpv6BaEHD#1", action: "ignore" }],
  ]) {
    const response = await api.inject({
      url: "http://localhost" + path,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      payload: JSON.stringify(body),
    });
    assert.equal(response.statusCode, 401);
  }
  assert.equal(
    (await api.inject({ url: "http://localhost/api/import-reviews" }))
      .statusCode,
    401,
  );
});

test("canceling an in-flight import does not advance its checkpoint or save results", async () => {
  const { pool, store } = fixture();
  const job = {
    id: "cancel",
    status: "running",
    job_type: "import",
    source: {
      kind: "video",
      input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
    },
    cursor: {
      page: 1,
      position: 0,
      items: [{ bvid: "BV1fpv6BaEHD" }],
      finished: true,
    },
    completed: 0,
    added: 0,
    pending: 0,
    filtered: 0,
  };
  store.jobs.set(job.id, job);
  await runImportJob(pool, clone(job), {
    read: async (path, signal) => {
      job.status = "cancelled";
      return new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  });
  assert.equal(store.jobs.get(job.id).completed, 0);
  assert.equal(store.jobs.get(job.id).cursor.position, 0);
  assert.equal(store.reviews.size, 0);
  assert.equal(store.library.videos.length, 0);
  assert.equal(store.jobs.get(job.id).status, "cancelled");
});

test("library writes and checkpoint advance roll back together if the progress commit fails", async () => {
  const { pool, store } = fixture();
  const job = {
    id: "atomic",
    status: "running",
    job_type: "import",
    source: {
      kind: "video",
      input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
    },
    cursor: {
      page: 1,
      position: 0,
      items: [{ bvid: "BV1fpv6BaEHD" }],
      finished: true,
    },
    completed: 0,
    added: 0,
    pending: 0,
    filtered: 0,
  };
  store.jobs.set(job.id, job);
  const query = async (sql, values) => {
    if (sql.includes("completed=completed+1")) throw Error("commit failed");
    return pool.query(sql, values);
  };
  const failingPool = { query, connect: async () => ({ query, release() {} }) };
  const item = {
    ...video("BV1fpv6BaEHD", "【ニコカラ】Song Alpha"),
    parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
  };
  await runImportJob(failingPool, clone(job), {
    read: async () => ({ item }),
    now: () => 1000,
  });
  assert.equal(store.jobs.get(job.id).completed, 0);
  assert.equal(store.jobs.get(job.id).cursor.position, 0);
  assert.equal(store.library.videos.length, 0);
  assert.equal(store.version, "old");
  assert.equal(store.jobs.get(job.id).status, "paused");
});

test("no fuzzy candidates automatically import to unclassified without generating a review", async () => {
  const { pool, store } = fixture();
  const result = await importItem(
    pool,
    { data: store.library, version: store.version },
    {
      ...video("BV1fpv6BaEHD", "【ニコカラ】ZZZXQ"),
      parts: [{ page: 1, part: "ZZZXQ", duration: 120 }],
    },
    "job",
  );
  assert.equal(result.pending, 0);
  assert.equal(result.added, 1);
  assert.equal(store.library.tracks.at(-1).title, "未归类");
  assert.equal(store.reviews.size, 0);
});
test("manual selection supports multiple songs atomically, deduplicates and rejects stale targets", async () => {
  const { pool, store } = fixture();
  store.library.tracks.push({
    id: "b",
    title: "Song Beta",
    aliases: [],
    tagIds: [],
  });
  store.library.versions.push({
    id: "vb",
    trackId: "b",
    displayName: "Other",
    tagIds: [],
  });
  store.reviews.set("review", {
    id: "review",
    status: "pending",
    payload: {
      item: video("BV1fpv6BaEHD"),
      part: { page: 1, part: "Song Alph", duration: 120 },
    },
  });
  await assert.rejects(
    resolveImportReview(pool, {
      id: "review",
      action: "match",
      targets: [{ trackId: "a", versionId: "v" }, { trackId: "deleted" }],
    }),
    (e) => e.status === 409,
  );
  assert.equal(store.library.videos.length, 0);
  assert.equal(store.reviews.get("review").status, "pending");
  const result = await resolveImportReview(pool, {
    id: "review",
    action: "match",
    targets: [
      { trackId: "a", versionId: "v" },
      { trackId: "b", versionId: "vb" },
      { trackId: "a", versionId: "v" },
    ],
  });
  assert.equal(result.added, 2);
  assert.equal(store.library.videos.length, 2);
  assert.equal(
    (
      await resolveImportReview(pool, {
        id: "review",
        action: "match",
        targets: [{ trackId: "a" }],
      })
    ).added,
    0,
  );
});

test("UP playback cursor is durable across a page failure and a fresh runner", async () => {
  const { pool, store } = fixture(),
    created = await createImportJob(pool, { input: "123" });
  const job = store.jobs.get(created.id);
  job.status = "running";
  await runImportJob(pool, clone(job), {
    read: async (query) => {
      if (query.input.page === 1)
        return {
          items: [{ bvid: "BV0000000001", unavailable: true }],
          finished: false,
          total: null,
          nextSourceCursor: "123456",
        };
      assert.equal(query.input.after, "123456");
      throw Error("temporary page failure");
    },
  });
  assert.equal(job.status, "paused");
  assert.equal(job.completed, 1);
  assert.equal(job.cursor.page, 2);
  assert.equal(job.cursor.sourceCursor, "123456");
  job.status = "running";
  await runImportJob(pool, clone(job), {
    read: async (query) => {
      assert.equal(query.input.page, 2);
      assert.equal(query.input.after, "123456");
      return {
        items: [{ bvid: "BV0000000002", unavailable: true }],
        finished: true,
        total: null,
        nextSourceCursor: "789012",
      };
    },
  });
  assert.equal(job.status, "completed");
  assert.equal(job.completed, 2);
});

test("video import errors persist the actual rejected endpoint and codes without advancing", async () => {
  const { pool, store } = fixture(),
    created = await createImportJob(pool, {
      input: "https://www.bilibili.com/video/BV1gDpu6zEDg/",
    });
  const job = store.jobs.get(created.id);
  job.status = "running";
  const failure = {
    message: "视频标签被 B 站风控拦截：HTTP 412",
    code: "BILIBILI_REQUEST_REJECTED",
    stage: "视频标签",
    httpStatus: 412,
    upstreamCode: -412,
    retryable: true,
  };
  await runImportJob(pool, clone(job), {
    now: () => 1000,
    wait: async () => {},
    read: (query, signal, options) =>
      readImportRequest(query, signal, {
        ...options,
        lookup: async () => ({ status: 502, body: failure }),
      }),
  });
  assert.equal(job.status, "paused");
  assert.equal(job.completed, 0);
  assert.equal(job.cursor.position, 0);
  assert.deepEqual(job.failures, [{ ...failure, attempts: 3 }]);
  assert.equal(store.library.videos.length, 0);
});

test("deleted resolved resource can be reimported and reviewed again without duplicates", async () => {
  const { pool, store } = fixture(),
    item = video("BV1gDpu6zEDg");
  const row = () => ({ data: store.library, version: store.version });
  const first = await importItem(pool, row(), item, "original");
  assert.equal(first.pending, 1);
  const id = "BV1gDpu6zEDg#1";
  await resolveImportReview(pool, {
    id,
    action: "match",
    trackId: "a",
    versionId: "v",
  });
  assert.equal(store.library.videos.length, 1);
  assert.deepEqual(await importItem(pool, row(), item, "repeat"), {
    added: 0,
    pending: 0,
    filtered: 0,
  });
  store.library.videos = [];
  const reopened = await importItem(pool, row(), item, "reimport");
  assert.equal(reopened.pending, 1);
  assert.equal(store.reviews.size, 1);
  const review = store.reviews.get(id);
  assert.equal(review.status, "pending");
  assert.equal(review.job_id, "reimport");
  assert.equal(review.track_id, null);
  assert.equal(review.payload.item.bvid, item.bvid);
  assert.equal(
    (await importItem(pool, row(), item, "pending-repeat")).pending,
    0,
  );
  await resolveImportReview(pool, {
    id,
    action: "match",
    trackId: "a",
    versionId: "v",
  });
  assert.equal(store.library.videos.length, 1);
  assert.deepEqual(await importItem(pool, row(), item, "final-repeat"), {
    added: 0,
    pending: 0,
    filtered: 0,
  });
  assert.equal(store.library.videos.length, 1);
});

test("deleted resolved resource uses current unambiguous rules while ignored resources stay ignored", async () => {
  for (const status of ["resolved", "ignored", "pending"]) {
    const { pool, store } = fixture(),
      item = {
        ...video("BV1gDpu6zEDg", "【ニコカラ】Song Alpha"),
        parts: [{ page: 1, part: "Song Alpha", duration: 120 }],
      };
    store.reviews.set("BV1gDpu6zEDg#1", {
      id: "BV1gDpu6zEDg#1",
      job_id: "original",
      status,
      track_id: "a",
    });
    const result = await importItem(
      pool,
      { data: store.library, version: store.version },
      item,
      "reimport",
    );
    assert.equal(result.added, status === "resolved" ? 1 : 0);
    assert.equal(result.pending, 0);
    assert.equal(store.reviews.get("BV1gDpu6zEDg#1").status, status);
  }
});

test("reopened review rolls back with the reimport checkpoint on a failed commit", async () => {
  const { pool, store } = fixture(),
    created = await createImportJob(pool, {
      input: "https://www.bilibili.com/video/BV1gDpu6zEDg/",
    });
  store.jobs.get(created.id).status = "running";
  const id = "BV1gDpu6zEDg#1";
  store.reviews.set(id, {
    id,
    job_id: "original",
    status: "resolved",
    track_id: "a",
    payload: { old: true },
  });
  const original = pool.query;
  pool.query = async (sql, values) => {
    if (sql.includes("completed=completed+1")) throw Error("commit failed");
    return original(sql, values);
  };
  pool.connect = async () => ({ query: pool.query, release() {} });
  await runImportJob(pool, clone(store.jobs.get(created.id)), {
    read: async () => ({ item: video("BV1gDpu6zEDg") }),
    now: () => 1000,
  });
  assert.equal(store.jobs.get(created.id).status, "paused");
  assert.equal(store.jobs.get(created.id).completed, 0);
  assert.equal(store.reviews.get(id).status, "resolved");
  assert.equal(store.reviews.get(id).job_id, "original");
  assert.deepEqual(store.reviews.get(id).payload, { old: true });
});

test("manual imports validate saved targets, canonicalize links and preserve explicit parts", async () => {
  const { pool, store } = fixture(),
    input = {
      trackId: "a",
      urls: [
        "https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2&share_source=copy",
        "https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2",
      ],
    };
  const job = await createManualImportJob(pool, input);
  assert.equal(job.source.versionId, "v");
  assert.deepEqual(job.source.urls, [
    "https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2",
  ]);
  assert.equal(job.total, 1);
  assert.equal((await createManualImportJob(pool, input)).id, job.id);
  for (const bad of [
    { ...input, trackId: "missing" },
    { ...input, versionId: "wrong" },
    { ...input, urls: ["https://evil.test/video/BV1fpv6BaEHD/"] },
    { ...input, urls: ["https://www.bilibili.com/video/BV1fpv6BaEHD/?p=0"] },
  ])
    await assert.rejects(createManualImportJob(pool, bad));
  store.library.versions.push({
    id: "v2",
    trackId: "a",
    displayName: "Other",
    tagIds: [],
  });
  await assert.rejects(createManualImportJob(pool, input), /原唱/);
  assert.equal(
    (await createManualImportJob(pool, { ...input, versionId: "v2" })).source
      .versionId,
    "v2",
  );
});

test("manual batch adds ordinary titles and short parts directly, bypasses reviews and detects only vocal tags", async () => {
  const { pool, store } = fixture(),
    created = await createManualImportJob(pool, {
      trackId: "a",
      urls: [
        "https://www.bilibili.com/video/BV1fpv6BaEHD/",
        "https://www.bilibili.com/video/BV1qs411Z7KX/?p=2",
      ],
    });
  store.jobs.get(created.id).status = "running";
  store.reviews.set("BV1fpv6BaEHD#1", { status: "ignored" });
  await runImportJob(pool, clone(store.jobs.get(created.id)), {
    read: async (query) => {
      assert.equal(query.input.manual, true);
      return {
        item: {
          bvid: query.input.url.includes("BV1fpv")
            ? "BV1fpv6BaEHD"
            : "BV1qs411Z7KX",
          title: "普通视频，没有歌曲关键词",
          parts: [
            { page: 1, part: "On Vocal", duration: 5 },
            { page: 2, part: "Off Vocal", duration: 5 },
          ],
        },
      };
    },
  });
  const job = store.jobs.get(created.id);
  assert.equal(job.status, "completed");
  assert.equal(job.added, 3);
  assert.equal(job.pending, 0);
  assert.equal(job.filtered, 0);
  assert.equal(store.reviews.size, 1);
  assert.equal(store.reviews.get("BV1fpv6BaEHD#1").status, "ignored");
  assert(store.library.videos.every((v) => v.songVersionId === "v"));
  assert(store.library.videos[0].tagIds.includes("on"));
  assert(store.library.videos[1].tagIds.includes("off"));
  assert(
    store.library.videos.every(
      (v) =>
        !v.tagIds.includes("pending-review") &&
        !v.tagIds.includes("custom-time-anomaly"),
    ),
  );
  const row = { data: store.library, version: store.version };
  assert.equal(
    (
      await importManualItem(
        pool,
        row,
        {
          bvid: "BV1fpv6BaEHD",
          title: "Any",
          parts: [{ page: 1, part: "On Vocal", duration: 1 }],
        },
        created,
        created.source.urls[0],
      )
    ).added,
    0,
  );
});

test("manual imports do not redirect deleted songs or stale versions and retain checkpoints on failure", async () => {
  const { pool, store } = fixture(),
    created = await createManualImportJob(pool, {
      trackId: "a",
      urls: ["https://www.bilibili.com/video/BV1fpv6BaEHD/"],
    });
  store.jobs.get(created.id).status = "running";
  store.library.versions = [];
  await runImportJob(pool, clone(store.jobs.get(created.id)), {
    read: async () => ({ item: video("BV1fpv6BaEHD") }),
  });
  const job = store.jobs.get(created.id);
  assert.equal(job.status, "paused");
  assert.equal(job.completed, 0);
  assert.equal(job.cursor.position, 0);
  assert.equal(job.retry_not_before, null);
  assert.equal(store.library.videos.length, 0);
});

test("manual import submission requires account authorization", async () => {
  const { pool } = fixture(),
    api = createTestApp(pool, { allowPublicEdit: false });
  const response = await api.inject({
    url: "http://localhost/api/resource-jobs",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    payload: JSON.stringify({
      manualImport: {
        trackId: "a",
        urls: ["https://www.bilibili.com/video/BV1fpv6BaEHD/"],
      },
    }),
  });
  assert.equal(response.statusCode, 401);
});
