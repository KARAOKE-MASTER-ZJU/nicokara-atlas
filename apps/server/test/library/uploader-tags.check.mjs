import test from "node:test";
import assert from "node:assert/strict";
import { enforceUploaderTags } from "../../dist/modules/library/tags.js";
test("uploader tags use UID and cannot be changed or removed by editing", () => {
  const old = {
    tags: [],
    videos: [{ id: "v", uploader: "Original", uploaderId: "123", tagIds: [] }],
  };
  enforceUploaderTags(old);
  const edited = structuredClone(old);
  edited.tags[0].name = "Wrong";
  edited.videos[0].uploaderId = "999";
  edited.videos[0].uploader = "Wrong";
  edited.videos[0].tagIds = [];
  enforceUploaderTags(edited, old);
  assert.equal(edited.tags[0].name, "Original");
  assert.equal(edited.videos[0].uploaderId, "123");
  assert.deepEqual(edited.videos[0].tagIds, ["uploader-123"]);
  const before = JSON.stringify(edited);
  enforceUploaderTags(edited, old);
  assert.equal(JSON.stringify(edited), before);
});

test("manual label text and grouping survive uploader normalization while identity remains protected", () => {
  const data = {
    tags: [],
    videos: [{ id: "v", uploader: "Original", uploaderId: "123", tagIds: [] }],
  };
  enforceUploaderTags(data);
  Object.assign(data.tags[0], {
    name: "手动名称",
    category: "自定义分类",
    userEdited: true,
    sidebarGroup: "手动分组",
  });
  enforceUploaderTags(data);
  assert.equal(data.tags[0].name, "手动名称");
  assert.equal(data.tags[0].category, "自定义分类");
  assert.equal(data.tags[0].sidebarGroup, "手动分组");
  assert.equal(data.tags[0].uploaderId, "123");
});
