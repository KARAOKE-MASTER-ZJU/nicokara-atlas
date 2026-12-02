import test from "node:test";
import assert from "node:assert/strict";
import {
  duplicateTitleCandidates,
  singlePartTitleChanges,
} from "../dist/cli/repair-single-part-titles.js";
test("historical repair requires confirmed single-page metadata and preserves edited or multipart titles", () => {
  const video = (id) => ({
    id,
    title: "Title / Title",
    sourceTitle: "Title",
    sourcePartTitle: "Title",
    url: `https://www.bilibili.com/video/${id}/?p=1`,
    note: "keep",
    tagIds: ["off"],
  });
  const videos = [
    video("single"),
    video("multi"),
    video("failed"),
    { ...video("edited"), title: "Custom title" },
  ];
  const before = structuredClone(videos),
    candidates = duplicateTitleCandidates({ videos });
  const directories = new Map([
    [videos[0].url, { parts: [{ page: 1 }] }],
    [videos[1].url, { parts: [{ page: 1 }, { page: 2 }] }],
  ]);
  assert.deepEqual(singlePartTitleChanges(candidates, directories), [
    { id: "single", before: "Title / Title", after: "Title" },
  ]);
  assert.deepEqual(videos, before);
});
