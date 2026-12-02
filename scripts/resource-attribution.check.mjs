import test from "node:test";
import assert from "node:assert/strict";
import {
  planSourceImport,
  prepareAssignedResourceParts,
  prepareNewResourceParts,
} from "@atlas/shared/rules/new-resource-rules";
import { appendSearchResources } from "#atlas-server/dist/modules/resources/search/attribution.js";
import { searchCandidateGate } from "@atlas/shared/rules/search-rules";

const tracks = [
  "LOUDER",
  "Ave Mujica",
  "KiLLKiSS",
  "SPARK-AGAIN",
  "again",
  "'S/' The Way",
  "輪舞-revolution",
  "Revolution",
  "春日影",
  "君に届け",
  "顔",
  "P1",
  "live",
].map((title) => ({ id: title, title, aliases: [], tagIds: [] }));
const versions = tracks.map((t) => ({
  id: "v:" + t.id,
  trackId: t.id,
  displayName: ["KiLLKiSS", "'S/' The Way", "顔"].includes(t.id)
    ? "Ave Mujica"
    : t.id === "LOUDER"
      ? "Roselia"
      : "Singer",
  tagIds: [],
}));
const item = (title, parts = ["On Vocal"]) => ({
  bvid: "BVfixture",
  title: "【ニコカラ】" + title,
  parts: parts.map((part, index) => ({
    page: index + 1,
    part,
    duration: "3:00",
  })),
});
const plan = (title, parts) =>
  planSourceImport(tracks, item(title, parts), versions);

test("credit parsing works in both directions and preserves complete hyphen/slash names", () => {
  for (const [title, expected] of [
    ["Unknown Artist - LOUDER", "LOUDER"],
    ["LOUDER - Unknown Artist", "LOUDER"],
    ["Ave Mujica - KiLLKiSS", "KiLLKiSS"],
    ["KiLLKiSS - Ave Mujica", "KiLLKiSS"],
    ["Ave Mujica「KiLLKiSS」", "KiLLKiSS"],
    ["【Ave Mujica】KiLLKiSS", "KiLLKiSS"],
    ["Spark-again-Aimer", "SPARK-AGAIN"],
    ["‘S/’ The Way -Ave Mujica", "'S/' The Way"],
    ["奥井雅美 - 輪舞-revolution（少女革命 OP）", "輪舞-revolution"],
  ])
    assert.equal(plan(title)[0].trackId, expected, title);
  assert.equal(plan("LOUDER - KiLLKiSS")[0].status, "review");
  const dualVersions = [
    ...versions,
    { id: "louder-artist", trackId: "Ave Mujica", displayName: "LOUDER" },
  ];
  assert.equal(
    planSourceImport(tracks, item("LOUDER - Ave Mujica"), dualVersions)[0]
      .status,
    "review",
  );
  assert.equal(
    plan("好想告诉你（君に届け）ED1 片想い（歌手：Chara）", ["片想い 原唱"])[0]
      .trackId,
    null,
  );
});

test("title fallback uses actual 19/20/21-page directories, with conflict and known-page exceptions", () => {
  for (const count of [1, 19, 20, 21]) {
    assert.equal(
      plan("LOUDER", Array(count).fill("opaque export label"))[0].trackId,
      "LOUDER",
    );
    assert.equal(
      plan("歌曲合集", Array(count).fill("LOUDER"))[0].trackId,
      "LOUDER",
    );
    assert.equal(
      plan("歌曲合集", Array(count).fill("On Vocal"))[0].trackId,
      null,
    );
    const source = item("LOUDER", Array(count).fill("opaque export label"));
    const assigned = prepareAssignedResourceParts(
      "LOUDER",
      source,
      planSourceImport(tracks, source, versions),
    );
    assert.equal(assigned.length, count);
    assert.equal(count > 1, new URL(assigned[0].url).searchParams.has("p"));
  }
  const conflict = plan("春日影", [
    "井上大輔 - 哀 戦士-k_off",
    "Ave Mujica - 顔-k",
  ]);
  assert.deepEqual(
    conflict.map((p) => p.trackId),
    [null, null],
  );
  assert.deepEqual(
    conflict.map((p) => p.reason),
    ["uncertain-part-credit", "conflicting-song"],
  );
  assert.equal(plan("LOUDER", ["正片下一P"])[0].reason, "placeholder");
});

test("format labels and technical suffixes share parsing, while exact catalog names remain significant", () => {
  for (const label of [
    "原唱 - 假名",
    "CD音源",
    "罗马音",
    "原唱版",
    "vocal off",
    "live音频/假名注音",
  ])
    assert.equal(plan("LOUDER", [label])[0].trackId, "LOUDER", label);
  for (const label of ["LOUDER-k_off", "LOUDER_x264", "LOUDER_On Vocal"])
    assert.equal(plan("歌曲合集", [label])[0].trackId, "LOUDER", label);
  for (const name of ["P1", "live"]) {
    assert.equal(plan("歌曲合集", [name])[0].trackId, name);
    assert.equal(plan("LOUDER", [name])[0].reason, "conflicting-song");
  }
  const aliasTracks = [
    { id: "a", title: "Official", aliases: ["Alias"], tagIds: [] },
  ];
  const source = item("Alias", ["CD音源"]);
  assert.equal(planSourceImport(aliasTracks, source)[0].trackId, "a");
  assert.equal(prepareNewResourceParts("Alias", source).length, 1);
});

test("same-name and version selection use page, title, then auxiliary evidence with token boundaries", () => {
  const ts = [
    { id: "a", title: "Song", aliases: [], tagIds: [] },
    { id: "b", title: "Song", aliases: [], tagIds: [] },
  ];
  const vs = [
    { id: "va", trackId: "a", displayName: "Ai", tagIds: [] },
    { id: "vb", trackId: "b", displayName: "Band", tagIds: [] },
  ];
  assert.equal(
    planSourceImport(ts, { ...item("Song"), description: "kawaii" }, vs)[0]
      .trackId,
    null,
  );
  assert.equal(
    planSourceImport(
      ts,
      { ...item("Song - Ai", ["Song - Band"]), description: "Ai" },
      vs,
    )[0].trackId,
    "b",
  );
  const multi = [
    { ...vs[0], trackId: "a" },
    { ...vs[1], trackId: "a" },
  ];
  const data = {
    tracks: ts.slice(0, 1),
    versions: multi,
    tags: [],
    videos: [],
  };
  const ambiguous = appendSearchResources(data, "a", [item("Song")]);
  assert.equal(ambiguous.added, 0);
  assert.equal(ambiguous.reviews[0].entry.reason, "ambiguous-version");
  const matched = appendSearchResources(data, "a", [item("Song - Band")]);
  assert.equal(matched.added, 1);
  assert.equal(matched.data.videos[0].songVersionId, "vb");
  assert.equal(
    appendSearchResources(matched.data, "a", [item("Song - Band")]).counts
      .duplicate,
    1,
  );
  assert.equal(
    appendSearchResources(data, "a", [item("Song - Band")], {
      reviewedIds: new Set(["BVfixture#1"]),
    }).added,
    0,
  );
  assert.equal(data.videos.length, 0);
});

test("incomplete metadata creates no synthetic page, and collection gate never authorizes assignment", () => {
  assert.deepEqual(
    planSourceImport(tracks, { title: "【ニコカラ】LOUDER" }, versions),
    [],
  );
  assert.deepEqual(
    planSourceImport(
      tracks,
      { ...item("LOUDER"), metadataComplete: false },
      versions,
    ),
    [],
  );
  assert.equal(
    searchCandidateGate("【卡拉OK系列】LOVELIVE!一起来唱", "", "LOUDER"),
    "collection",
  );
  assert.equal(searchCandidateGate("音乐合集", "", "LOUDER"), null);
  assert.equal(searchCandidateGate("【ニコカラ】普通标题", "", "LOUDER"), null);
  assert.equal(plan("卡拉OK合集", ["Unrelated"])[0].trackId, null);
});
