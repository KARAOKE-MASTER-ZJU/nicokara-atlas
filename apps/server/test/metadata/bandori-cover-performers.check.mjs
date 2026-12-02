import test from "node:test";
import assert from "node:assert/strict";
import { applyBandoriCoverPerformers } from "../../dist/modules/metadata/sources/bandori/covers/performers.js";
function fixture() {
  return {
    data: {
      tags: [{ id: "bandori-cover", name: "邦多利翻唱", scope: "track" }],
      tracks: [
        {
          id: "t",
          title: "Song",
          additionalIds: ["source-t"],
          tagIds: ["bandori-cover"],
        },
      ],
      versions: [
        {
          id: "original",
          trackId: "t",
          displayName: "Original",
          tagIds: [],
          originalArtistSource: { provider: "test" },
        },
      ],
      videos: [{ id: "video", songVersionId: "original" }],
    },
    full: {
      tracks: [{ id: "source-t", songType: "cover" }],
      performers: [{ id: "band", name: "MyGO!!!!!", aliases: [] }],
      versions: [
        {
          id: "source-v",
          trackId: "source-t",
          performerIds: ["band"],
          sources: [
            {
              source: "bestdori",
              id: "bestdori:music:1",
              url: "https://bestdori.com/info/songs/1",
            },
          ],
        },
      ],
    },
  };
}
test("attaches cover credits and filter tags to originals without adding versions", () => {
  const { data, full } = fixture(),
    videos = structuredClone(data.videos);
  const report = applyBandoriCoverPerformers(data, full);
  assert.equal(report.addedVersions, 0);
  assert.equal(report.linkedVersions, 1);
  assert.equal(data.versions.length, 1);
  assert.equal(data.versions[0].displayName, "Original");
  assert.deepEqual(data.videos, videos);
  assert.equal(
    data.versions[0].bandoriCoverCredits[0].performerNames[0],
    "MyGO!!!!!",
  );
  assert.ok(data.versions[0].tagIds.length);
  const before = structuredClone(data);
  applyBandoriCoverPerformers(data, full);
  assert.deepEqual(data, before);
});
test("removes only auto-created cover versions and moves all their resources to original", () => {
  const { data, full } = fixture();
  data.versions.push({
    id: "bandori-cover-version:old",
    trackId: "t",
    displayName: "MyGO!!!!!",
    tagIds: [],
    note: "keep",
    bandoriCoverSource: { versionId: "source-v" },
  });
  data.videos.push({
    id: "new-resource",
    songVersionId: "bandori-cover-version:old",
  });
  const report = applyBandoriCoverPerformers(data, full);
  assert.equal(report.removedVersions, 1);
  assert.equal(report.movedResources, 1);
  assert.equal(data.versions.length, 1);
  assert.ok(data.videos.every((v) => v.songVersionId === "original"));
  assert.equal(data.versions[0].note, "keep");
});
test("matches by source identity only and rejects missing credits, conflicts and originals", () => {
  for (const change of [
    { id: "same-title-only" },
    { songType: "original" },
    { typeConflict: true },
  ]) {
    const { data, full } = fixture();
    Object.assign(full.tracks[0], change);
    assert.equal(applyBandoriCoverPerformers(data, full).addedVersions, 0);
  }
  for (const change of [
    { performerIds: ["missing"] },
    { sources: [] },
    { performerIds: [] },
  ]) {
    const { data, full } = fixture();
    Object.assign(full.versions[0], change);
    const report = applyBandoriCoverPerformers(data, full);
    assert.equal(report.addedVersions, 0);
    assert.equal(report.missingCredits.length, 1);
  }
});
test("imports all explicit versions including Moenotes alternate vocals and links existing credits without duplicates", () => {
  const { data, full } = fixture();
  data.versions.push({
    id: "manual",
    trackId: "t",
    displayName: "MyGO!!!!!",
    tagIds: [],
    note: "keep",
  });
  full.performers.push({ id: "person", name: "高松 燈" });
  full.versions.push({
    id: "another",
    trackId: "source-t",
    performerIds: ["person"],
    sources: [
      {
        source: "moenotes",
        id: "moenotes:1:another:1",
        url: "https://bdon.moe/music/1",
      },
    ],
  });
  const report = applyBandoriCoverPerformers(data, full);
  assert.equal(report.linkedVersions, 4);
  assert.equal(report.addedVersions, 0);
  assert.equal(data.versions[1].note, "keep");
  assert.equal(data.versions.length, 2);
  assert.equal(
    data.versions[0].bandoriCoverCredits[1].performerNames[0],
    "高松 燈",
  );
});
