import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyAssociationReview } from "../../dist/domains/resources/association-review.js";
import {
  planSourceImport,
  prepareAssignedResourceParts,
} from "@atlas/shared/rules/new-resource-rules";
const review = JSON.parse(
  readFileSync(
    "scripts/metadata/reviews/fuji-resource-associations-20261013.json",
    "utf8",
  ),
);
const entries = review.groups.flatMap((g) => g.associations);
const tracks = [
  ...new Map(
    entries.map((a) => [
      a.trackId,
      { id: a.trackId, title: a.trackTitle, aliases: [] },
    ]),
  ).values(),
];
const versions = [
  ...new Map(
    entries.map((a) => [
      a.songVersionId,
      { id: a.songVersionId, trackId: a.trackId, displayName: a.performer },
    ]),
  ).values(),
];
const videos = entries.map((a) => ({
  id: a.videoId,
  url: a.url,
  songVersionId: a.songVersionId,
  sourceTitle: a.sourceTitle,
  sourcePartTitle: a.sourcePartTitle,
  tagIds: ["manual"],
  note: "preserve",
}));

test("all 52 reviewed cases cannot automatically reattach a removed association", () => {
  assert.equal(review.groups.length, 52);
  for (const group of review.groups) {
    const item = {
      title: group.evidence.title,
      description: group.evidence.description,
      tags: group.evidence.tags,
      parts: [
        { page: Number(group.key.split("#")[1]), part: group.evidence.part },
      ],
    };
    const plan = planSourceImport(tracks, item, versions)[0];
    const forbidden = group.associations
      .filter((a) => a.action === "remove")
      .map((a) => a.trackId);
    assert(
      !plan?.trackId || !forbidden.includes(plan.trackId),
      group.key + " incorrectly accepted " + plan?.trackId,
    );
  }
});
test("review removes exactly 76 wrong links and preserves the 28 correct links and unrelated data", () => {
  const data = {
    tracks,
    versions,
    tags: [],
    videos: [...videos, { id: "unrelated", url: "manual", note: "untouched" }],
  };
  const original = JSON.stringify(data),
    result = applyAssociationReview(data, review);
  assert.equal(result.report.removed, 76);
  assert.equal(result.report.kept, 28);
  assert.deepEqual(
    result.library.videos,
    data.videos.filter((v) => !result.report.removedIds.includes(v.id)),
  );
  assert.equal(JSON.stringify(data), original);
  assert.equal(
    applyAssociationReview(result.library, review).report.removed,
    0,
  );
  const changed = structuredClone(data);
  changed.videos[0].url += "?p=9";
  assert.throws(() => applyAssociationReview(changed, review), /changed/);
});
test("named pages outrank main title, metadata never selects songs and ambiguous same names need identity", () => {
  const t = [
    { id: "a", title: "Song Alpha" },
    { id: "b", title: "Song Beta" },
    { id: "c", title: "ハミングロード" },
    { id: "d", title: "ハミングバード" },
  ];
  const item = {
    bvid: "BVTEST",
    title: "【ニコカラ】Song Alpha",
    parts: [{ page: 1, part: "Song Beta" }],
  };
  assert.equal(
    prepareAssignedResourceParts("a", item, planSourceImport(t, item)).length,
    0,
  );
  assert.equal(planSourceImport(t, item)[0].trackId, null);
  assert.equal(planSourceImport(t, item)[0].reason, "conflicting-song");
  assert.equal(
    planSourceImport(t, {
      title: "【ニコカラ】ハミングバード",
      parts: [{ page: 1, part: "" }],
    })[0].trackId,
    "d",
  );
  assert.equal(
    planSourceImport(t, {
      title: "【ニコカラ】Other【Song Alpha】",
      parts: [{ page: 1, part: "" }],
    })[0].trackId,
    null,
  );
  assert.equal(
    planSourceImport(t, {
      title: "【ニコカラ】Unknown Artist - Song Alpha",
      parts: [{ page: 1, part: "" }],
    })[0].trackId,
    "a",
  );
});
