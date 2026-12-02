import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyVocal,
  applyVocalResult,
  canonicalVocalUrl,
} from "../../dist/domains/vocal/classification.js";
import {
  publicVocalJob,
  createVocalJob,
} from "../../dist/domains/vocal/service.js";
import { addExclusiveVideoTag } from "@atlas/shared/rules/tag-rules";
import {
  publicAudioInfo,
  fetchPublicAudio,
} from "../../dist/domains/vocal/public-audio.js";
const item = { videoId: "a", url: "https://www.bilibili.com/video/BVTEST/" };
const library = () => ({
  tags: [],
  videos: [{ id: "a", url: item.url, tagIds: ["vocal-unmarked", "manual"] }],
});
test("failed resources before the current cursor can be requeued while pending resources stay deduplicated", async () => {
  const data = library();
  data.videos.push({
    id: "waiting",
    url: item.url,
    tagIds: ["vocal-unmarked"],
  });
  const active = {
    id: "job",
    items: [item, { videoId: "waiting", url: item.url }],
    completed: 1,
    elapsed_seconds: 0,
  };
  let merged;
  const client = {
    release() {},
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM")) return { rows: [{ data }] };
      if (sql.startsWith("SELECT * FROM vocal_jobs")) return { rows: [active] };
      if (sql.startsWith("UPDATE vocal_jobs SET items"))
        merged = JSON.parse(args[1]);
      return { rows: [] };
    },
  };
  assert.equal(
    (
      await createVocalJob(
        { connect: async () => client },
        ["a", "waiting"],
        null,
      )
    ).total,
    3,
  );
  assert.deepEqual(
    merged.map((i) => i.videoId),
    ["a", "waiting", "a"],
  );
});
test("selecting over 10000 resources queues only eligible saved resources and deduplicates IDs", async () => {
  const videos = Array.from({ length: 10001 }, (_, i) => ({
    id: "labeled-" + i,
    url: item.url,
    tagIds: [i % 2 ? "on" : "off"],
  }));
  videos.push(
    ...[
      {
        id: "eligible",
        url: item.url,
        tagIds: ["vocal-unmarked", "pending-review"],
      },
      {
        id: "unavailable",
        url: item.url,
        tagIds: ["vocal-unmarked"],
        available: false,
      },
      {
        id: "unsupported",
        url: "https://example.com/",
        tagIds: ["vocal-unmarked"],
      },
      { id: "occupied", url: item.url, tagIds: ["vocal-unmarked"] },
    ],
  );
  const active = {
    id: "existing",
    status: "running",
    items: [{ videoId: "occupied", url: item.url }],
    completed: 0,
    elapsed_seconds: 0,
  };
  let queued;
  const client = {
    release() {},
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM"))
        return { rows: [{ data: { videos } }] };
      if (sql.startsWith("SELECT * FROM vocal_jobs")) return { rows: [active] };
      if (sql.startsWith("UPDATE vocal_jobs SET items"))
        queued = JSON.parse(args[1]);
      return { rows: [] };
    },
  };
  const result = await createVocalJob(
    { connect: async () => client },
    [...videos.map((v) => v.id), "eligible"],
    null,
  );
  assert.equal(result.total, 2);
  assert.deepEqual(
    queued.map((i) => i.videoId),
    ["occupied", "eligible"],
  );
});

test("over 10000 eligible resources are all queued without truncation", async () => {
  const videos = Array.from({ length: 10001 }, (_, i) => ({
    id: "unmarked-" + i,
    url: item.url,
    tagIds: ["vocal-unmarked"],
  }));
  let queued;
  const client = {
    release() {},
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM"))
        return { rows: [{ data: { videos } }] };
      if (sql.startsWith("INSERT INTO vocal_jobs")) {
        queued = JSON.parse(args[1]);
        return {
          rows: [
            { id: args[0], items: queued, completed: 0, elapsed_seconds: 0 },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client };
  assert.equal(
    (
      await createVocalJob(
        pool,
        videos.map((v) => v.id),
        null,
      )
    ).total,
    10001,
  );
  assert.equal(queued.at(-1).videoId, "unmarked-10000");
  await assert.rejects(createVocalJob(pool, ["missing"], null), {
    status: 400,
  });
});
test("unmarked resources awaiting review enter automatic jobs and keep their review tag after detection", async () => {
  const data = library();
  data.videos[0].tagIds.push("pending-review");
  const client = {
    release() {},
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM")) return { rows: [{ data }] };
      if (sql.startsWith("INSERT INTO vocal_jobs"))
        return {
          rows: [
            {
              id: args[0],
              items: JSON.parse(args[1]),
              completed: 0,
              elapsed_seconds: 0,
            },
          ],
        };
      return { rows: [] };
    },
  };
  assert.equal(
    (await createVocalJob({ connect: async () => client }, ["a"], null)).total,
    1,
  );
  for (const mean of [0.002, 0.04, 0.006]) {
    const copy = structuredClone(data);
    assert.notEqual(
      applyVocalResult(copy, item, { mean, coverage: 0.2 }).outcome,
      "skipped",
    );
    assert(copy.videos[0].tagIds.includes("pending-review"));
  }
  for (const label of ["on", "off"]) {
    const copy = structuredClone(data);
    copy.videos[0].tagIds.push(label);
    assert.equal(
      applyVocalResult(copy, item, { mean: 0.04, coverage: 1 }).outcome,
      "skipped",
    );
  }
});
test("manual relabel jobs snapshot selected labels while automatic jobs retain their existing eligibility rules", async () => {
  const data = library();
  data.videos[0].tagIds = ["on", "pending-review"];
  const client = {
    release() {},
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM")) return { rows: [{ data }] };
      if (sql.startsWith("INSERT INTO vocal_jobs"))
        return {
          rows: [
            {
              id: args[0],
              items: JSON.parse(args[1]),
              completed: 0,
              elapsed_seconds: 0,
            },
          ],
        };
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client };
  await assert.rejects(createVocalJob(pool, ["a"], null), { status: 400 });
  const job = await createVocalJob(pool, ["a"], null, { relabel: true });
  assert.equal(job.total, 1);
});
test("explicit relabeling handles existing vocal and review labels but preserves later manual edits", () => {
  for (const tags of [
    ["on", "manual"],
    ["off"],
    ["pending-review", "vocal-unmarked"],
    ["vocal-pending-confirmation"],
  ]) {
    const data = library();
    data.videos[0].tagIds = [...tags];
    const selected = { ...item, relabel: true, expectedTags: [...tags].sort() };
    assert.equal(
      applyVocalResult(data, selected, { mean: 0.04, coverage: 0.8 }).label,
      "on",
    );
    assert(data.videos[0].tagIds.includes("on"));
    if (tags.includes("pending-review"))
      assert(data.videos[0].tagIds.includes("pending-review"));
    data.videos[0].tagIds.push("new-manual-tag");
    const before = structuredClone(data);
    assert.equal(
      applyVocalResult(data, selected, { mean: 0.001, coverage: 0 }).outcome,
      "skipped",
    );
    assert.deepEqual(data, before);
  }
});
test("frozen mean and strictly greater than 60% boundaries", () => {
  for (const [mean, coverage, want] of [
    [0.004, 0, "off"],
    [0.004001, 1, "review"],
    [0.03, 0, "on"],
    [0.01, 0.6, "review"],
    [0.01, 0.600001, "on"],
    [0.0099, 1, "review"],
    [null, 1, "review"],
    [NaN, 1, "review"],
    [0.02, Infinity, "review"],
  ])
    assert.equal(classifyVocal(mean, coverage), want);
});
test("automatic tags preserve manual tags and uncertainty remains searchable", () => {
  for (const [mean, label] of [
    [0.002, "off"],
    [0.04, "on"],
    [0.006, "review"],
  ]) {
    const data = library();
    data.videos[0].tagIds.push("vocal-pending-confirmation");
    assert.equal(
      applyVocalResult(data, item, { mean, coverage: 0.2 }).label,
      label,
    );
    assert.ok(data.videos[0].tagIds.includes("manual"));
    assert.deepEqual(
      data.videos[0].tagIds,
      label === "review"
        ? ["manual", "vocal-pending-confirmation"]
        : ["manual", label],
    );
    if (label === "review")
      assert.equal(
        data.tags.find((t) => t.id === "vocal-pending-confirmation").name,
        "Vocal待确认",
      );
  }
  assert.deepEqual(
    addExclusiveVideoTag(
      ["manual", "vocal-unmarked", "vocal-pending-confirmation"],
      "on",
    ),
    ["manual", "on"],
  );
});
test("background result never replaces manually changed or deleted resources", () => {
  for (const edit of [
    (d) => (d.videos[0].tagIds = ["on"]),
    (d) => (d.videos[0].url += "?p=2"),
    (d) => (d.videos = []),
  ]) {
    const data = library();
    edit(data);
    const before = structuredClone(data);
    assert.equal(
      applyVocalResult(data, item, { mean: 0.002, coverage: 0 }).outcome,
      "skipped",
    );
    assert.deepEqual(data, before);
  }
});
test("canonical download links reject other hosts and invalid parts", () => {
  assert.equal(canonicalVocalUrl(item.url + "?p=2&foo=x"), item.url + "?p=2");
  for (const url of [
    "https://evil.com/video/BVTEST/",
    "https://www.bilibili.com.evil.com/video/BVTEST/",
    "https://www.bilibili.com/video/BVTEST/?p=-1",
  ])
    assert.equal(canonicalVocalUrl(url), null);
});
test("progress exposes counts and ETA without actor, URLs or raw results", () => {
  const row = {
    id: "j",
    items: [item, item, item],
    completed: 1,
    elapsed_seconds: 20,
    actor: { secret: 1 },
    results: [item],
  };
  const result = publicVocalJob(row);
  assert.equal(result.estimated_seconds, 40);
  assert.equal(result.total, 3);
  assert.equal(result.items, undefined);
  assert.equal(result.actor, undefined);
  assert.equal(result.results, undefined);
});
test("public audio fallback selects the correct part and accepts only audio CDN URLs", async () => {
  const video = {
    bvid: "BVTEST",
    title: "Title",
    pages: [
      { page: 1, cid: 1, duration: 100 },
      { page: 2, cid: 2, duration: 200 },
    ],
  };
  const play = {
    dash: {
      audio: [
        { id: 1, baseUrl: "https://upos.bilivideo.com/audio.m4s" },
        { id: 2, baseUrl: "http://localhost/private" },
      ],
    },
  };
  const info = publicAudioInfo(item.url + "?p=2", video, play);
  assert.equal(info.duration, 200);
  assert.equal(info.formats.length, 1);
  assert.equal(info.formats[0].vcodec, "none");
  assert.throws(
    () => publicAudioInfo(item.url + "?p=3", video, play),
    /分P不存在/,
  );
  const urls = [];
  await fetchPublicAudio(
    item.url + "?p=2",
    new AbortController().signal,
    async (url) => {
      urls.push(url);
      return Response.json({ code: 0, data: urls.length === 1 ? video : play });
    },
  );
  assert.equal(new URL(urls[1]).searchParams.get("cid"), "2");
  await assert.rejects(
    fetchPublicAudio(item.url, new AbortController().signal, async () =>
      Response.json({ code: -352, data: { v_voucher: "test" } }),
    ),
    /需要验证/,
  );
});

test("all Vocal states replace every other Vocal state and preserve unrelated tags", () => {
  const states = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];
  for (const chosen of states)
    assert.deepEqual(addExclusiveVideoTag(["manual", ...states], chosen), [
      "manual",
      chosen,
    ]);
  assert.deepEqual(addExclusiveVideoTag(["manual", "on"], "other"), [
    "manual",
    "on",
    "other",
  ]);
});
