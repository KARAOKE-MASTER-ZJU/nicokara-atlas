import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSearchReviews } from "../dist/cli/cleanup-search-reviews.js";
test("search cleanup only restores resources matching the original selected songs and deduplicates", () => {
  const data = {
    tags: [],
    tracks: [{ id: "a", title: "Song Alpha", aliases: [], tagIds: [] }],
    versions: [{ id: "v", trackId: "a", displayName: "Singer", tagIds: [] }],
    videos: [],
  };
  const row = (bvid, title) => ({
    id: bvid + "#1",
    track_ids: ["a"],
    payload: {
      item: { bvid, title: "【ニコカラ】" + title, author: "UP" },
      part: { page: 1, part: title, duration: "2:00" },
    },
  });
  const result = reconcileSearchReviews(data, [
    row("BV1fpv6BaEHD", "Song Alpha"),
    row("BV1abcde1234", "Other"),
  ]);
  assert.equal(result.merged, 1);
  assert.equal(result.discarded, 1);
  assert.equal(result.added, 1);
  assert.equal(data.videos.length, 0);
  const again = reconcileSearchReviews(result.data, [
    row("BV1fpv6BaEHD", "Song Alpha"),
  ]);
  assert.equal(again.added, 0);
  assert.equal(again.merged, 1);
});
