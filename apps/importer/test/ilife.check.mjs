import assert from "node:assert/strict";
import test from "node:test";
import { findCollector } from "../src/sources/index.ts";

test("iLiFE! 只读 iTunes，合并年份重录，区分个人演唱与团体版", async () => {
  const names = [
    "会いにKiTE!(2025ver.)",
    "会いにKiTE!",
    "会いにKiTE! (2026 support ver.)",
    "sweet timer",
    "sweet timer (空詩かれん solo ver.)",
    "GRWMew(真守みゅうソロ曲)",
    "i REVOLUTION",
    "GRWMew(Instrumental)",
    "Spinel(真守みゅうソロSE)",
    "iLiFE! SE",
    "Purely Doll (with Noa Voice ver.)",
    "其他艺人",
  ];
  const http = {
    async json(url) {
      const u = new URL(url);
      assert.equal(u.hostname, "itunes.apple.com");
      assert.equal(u.searchParams.get("country"), "jp");
      if (u.searchParams.get("entity") === "album") {
        assert.equal(u.searchParams.get("id"), "1578837625");
        return { results: [{ collectionId: 101, collectionName: "Single" }] };
      }
      return {
        results: names.map((trackName, i) => ({
          trackName,
          kind: "song",
          trackId: i + 1,
          artistId: trackName === "其他艺人" ? 42 : 1578837625,
          artistName:
            trackName === "i REVOLUTION"
              ? "iLiFE! & Fear, and Loathing in Las Vegas"
              : "iLiFE!",
          collectionId: 101,
          collectionName: "Single",
        })),
      };
    },
  };
  const run = async () =>
    (await findCollector("ilife").collect(http, () => {})).songs;
  const songs = await run();
  assert.equal(songs.length, 5);
  assert.equal(songs.find((s) => s.title === "会いにKiTE!").aliases.length, 2);
  const [band, solo] = songs.filter((s) => s.title === "sweet timer");
  assert.equal(band.group, solo.group);
  assert.notEqual(band.ref, solo.ref);
  assert.deepEqual(solo.artists, ["空詩かれん"]);
  assert.deepEqual(songs.find((s) => s.title === "GRWMew").artists, [
    "真守みゅう",
  ]);
  assert.deepEqual(songs.find((s) => s.title === "i REVOLUTION").artists, [
    "iLiFE!",
    "Fear, and Loathing in Las Vegas",
  ]);
  names.reverse();
  assert.deepEqual(
    (await run()).map((s) => s.ref).sort(),
    songs.map((s) => s.ref).sort(),
  );
});
