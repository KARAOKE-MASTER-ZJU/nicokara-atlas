import test from "node:test";
import assert from "node:assert/strict";
import { resourcePriority } from "../../../apps/web/src/domain/catalog/resources.ts";
import {
  calculateVideoWeight,
  countCollectionSongs,
  applyVideoWeight,
  WEIGHT_VERSION,
} from "@atlas/bilibili";
const now = 1800000000;
test("favorite-only formula ignores views and follows agreed time decay", () => {
  for (const [days, expected] of [
    [0, 100],
    [365, 75],
    [730, 62.5],
    [1825, 51.56],
  ])
    assert.equal(
      calculateVideoWeight(999999, 100, now - days * 86400, now),
      expected,
    );
  assert.equal(
    calculateVideoWeight(0, 100, now, now),
    calculateVideoWeight(9999999, 100, now, now),
  );
  assert.equal(calculateVideoWeight(99, 0, now, now), 0);
  assert.equal(calculateVideoWeight(99, 10, null, now), 0);
});
test("collection penalty starts at five distinct songs and vocal variants are merged", () => {
  assert.equal(calculateVideoWeight(0, 100, now, now, 4), 100);
  assert.equal(calculateVideoWeight(0, 100, now, now, 5), 84.59);
  assert.equal(calculateVideoWeight(0, 100, now, now, 10), 50.3);
  const parts = ["on_vocal_live", "off_vocal_live"].map((part) => ({ part }));
  assert.equal(countCollectionSongs(parts), 1);
  const songParts = [
    "Song (On Vocal)",
    "Song（Off Vocal）",
    "Song Live",
    "Another Song",
  ].map((part) => ({ part }));
  assert.equal(countCollectionSongs(songParts), 2);
  assert.equal(
    countCollectionSongs(["123", "124"].map((part) => ({ part }))),
    1,
  );
  assert.equal(
    countCollectionSongs(["365 Days", "366 Days"].map((part) => ({ part }))),
    2,
  );
  assert.equal(
    countCollectionSongs(
      [
        "live音频/假名注音",
        "live音频/罗马音注音",
        "cd音频/假名注音",
        "cd音频/罗马音注音",
        "off vocal/假名注音",
        "off vocal/罗马音注音",
      ].map((part) => ({ part })),
    ),
    1,
  );
  assert.equal(
    countCollectionSongs(
      [
        "春日影",
        "井上大輔 - 哀 戦士-k_1",
        "井上大輔 - 哀 戦士-k_off",
        "井上大輔 - めぐりあい-k_1",
        "井上大輔 - めぐりあい-k_off",
      ].map((part) => ({ part })),
    ),
    3,
  );
});
test("weight metadata records formula version and collection size", () => {
  const item = applyVideoWeight(
    {
      favorites: 100,
      publishedDate: now,
      parts: Array.from({ length: 5 }, (_, i) => ({
        part: "Song " + String.fromCharCode(65 + i),
      })),
    },
    now,
  );
  assert.equal(item.videoWeight, 84.59);
  assert.equal(item.weightMetadata.songCount, 5);
  assert.equal(item.weightMetadata.version, WEIGHT_VERSION);
});
test("browser preference uses the same formula and never mixes legacy scores", () => {
  for (const days of [0, 365, 730])
    for (const songCount of [1, 4, 5, 20]) {
      const item = applyVideoWeight(
        { favorites: 100, publishedDate: now - days * 86400 },
        now,
        songCount,
      );
      assert.equal(
        resourcePriority({ weightMetadata: item.weightMetadata }, now * 1000),
        item.videoWeight,
      );
    }
  assert.equal(resourcePriority({ priority: 999999 }, now * 1000), 0);
});
