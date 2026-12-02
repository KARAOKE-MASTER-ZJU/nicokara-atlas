import test from "node:test";
import assert from "node:assert/strict";
import { enforceRecordingStatus } from "../../dist/domains/library/tags.js";
import { sourceCandidateQuery } from "@atlas/shared/rules/new-resource-rules";
test("classified resource removes only same video page from unclassified and preserves notes", () => {
  const d = {
    tags: [],
    tracks: [
      { id: "unclassified-resources", title: "未归类", tagIds: [] },
      { id: "a", title: "A", tagIds: [] },
      { id: "b", title: "B", tagIds: [] },
    ],
    versions: [
      { id: "u", trackId: "unclassified-resources" },
      { id: "v", trackId: "a" },
      { id: "w", trackId: "b" },
    ],
    videos: [
      {
        id: "old",
        songVersionId: "u",
        url: "https://www.bilibili.com/video/BV1dqRFBbEPi/?p=1",
        note: "备注",
      },
      {
        id: "other",
        songVersionId: "u",
        url: "https://www.bilibili.com/video/BV1dqRFBbEPi/?p=2",
      },
      {
        id: "new",
        songVersionId: "v",
        url: "https://www.bilibili.com/video/BV1dqRFBbEPi/?p=1&x=2",
      },
      {
        id: "multi",
        songVersionId: "w",
        url: "https://www.bilibili.com/video/BV1dqRFBbEPi/?p=1",
      },
    ],
  };
  enforceRecordingStatus(d);
  assert.deepEqual(
    d.videos.map((v) => v.id),
    ["other", "new", "multi"],
  );
  assert.equal(d.videos.find((v) => v.id === "multi").note, "备注");
  enforceRecordingStatus(d);
  assert.equal(d.videos.length, 3);
});
test("date and MV part titles fall back to source title for review candidates", () => {
  for (const part of ["2月14日 (2)", "1月29日", "现地MV", "Live", "Off Vocal"])
    assert.equal(sourceCandidateQuery({ title: "Song" }, { part }), "Song");
  assert.equal(
    sourceCandidateQuery({ title: "Album" }, { part: "Actual song" }),
    "Actual song",
  );
});
