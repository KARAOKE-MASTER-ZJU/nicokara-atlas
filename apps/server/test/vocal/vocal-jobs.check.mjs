import { pendingVocalItems } from "../../dist/modules/vocal/selection.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyVocal,
  applyVocalResult,
  canonicalVocalUrl,
} from "../../dist/modules/vocal/classification.js";
import { publicVocalJob } from "../../dist/modules/vocal/service.js";
import { addExclusiveVideoTag } from "@atlas/shared/rules/tag-rules";
import { fetchPublicAudio } from "../../dist/modules/vocal/audio/public-audio.js";
const item = { videoId: "a", url: "https://www.bilibili.com/video/BVTEST/" };
const library = () => ({
  tags: [],
  videos: [{ id: "a", url: item.url, tagIds: ["vocal-unmarked", "manual"] }],
});
test("only the pending suffix blocks resubmission, preserving library order", () => {
  const videos = ["finished", "waiting", "missing-tags"].map((id) => ({
    id,
    url: item.url,
    tagIds: id === "missing-tags" ? [] : ["vocal-unmarked"],
  }));
  const jobs = [
    { items: [{ videoId: "finished" }, { videoId: "waiting" }], completed: 1 },
  ];
  const selection = new Set(videos.map((video) => video.id));
  assert.deepEqual(
    pendingVocalItems(videos, selection, jobs, false).map(
      (item) => item.videoId,
    ),
    ["finished"],
  );
});

test("a bulk selection can queue more than 10000 eligible videos alongside ineligible ones", () => {
  const videos = Array.from({ length: 10001 }, (_, index) => ({
    id: String(index),
    url: item.url,
    tagIds: ["vocal-unmarked"],
  }));
  videos.push(
    {
      id: "unavailable",
      url: item.url,
      tagIds: ["vocal-unmarked"],
      available: false,
    },
    {
      id: "other-host",
      url: "https://example.org",
      tagIds: ["vocal-unmarked"],
    },
  );
  const items = pendingVocalItems(
    videos,
    new Set(videos.map((video) => video.id)),
    [],
    false,
  );
  assert.deepEqual(
    items.map((item) => item.videoId),
    videos.slice(0, 10001).map((video) => video.id),
  );
});

test("marking vocals preserves the unrelated review tag", () => {
  const data = library();
  data.videos[0].tagIds.push("pending-review");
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
test("only manual relabeling schedules an already labeled video and snapshots its tags", () => {
  const videos = [{ id: "a", url: item.url, tagIds: ["pending-review", "on"] }];
  assert.deepEqual(pendingVocalItems(videos, new Set(["a"]), [], false), []);
  assert.deepEqual(
    pendingVocalItems(videos, new Set(["a"]), [], true)[0].expectedTags,
    ["on", "pending-review"],
  );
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
  const urls = [];
  const fixture = async (url) => {
    urls.push(url);
    return Response.json({
      code: 0,
      data: new URL(url).pathname.endsWith("/view") ? video : play,
    });
  };
  const info = await fetchPublicAudio(
    item.url + "?p=2",
    new AbortController().signal,
    fixture,
  );
  assert.equal(info.duration, 200);
  assert.equal(info.formats.length, 1);
  assert.equal(info.formats[0].vcodec, "none");
  await assert.rejects(
    fetchPublicAudio(item.url + "?p=3", new AbortController().signal, fixture),
    /分P不存在/,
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
