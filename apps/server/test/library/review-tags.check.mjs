import test from "node:test";
import assert from "node:assert/strict";
import { enforceReviewTags } from "../../dist/modules/library/tags.js";
const make = (videos) => ({
  tags: [{ id: "pending-review", name: "待审核", scope: "video" }],
  tracks: [],
  versions: [],
  videos,
});
test("existing resources cannot acquire review status or forge eligibility", () => {
  const previous = make([{ id: "old", url: "old", tagIds: [] }]);
  assert.throws(
    () =>
      enforceReviewTags(
        make([
          {
            id: "old",
            url: "old",
            tagIds: ["pending-review"],
            reviewEligible: true,
          },
        ]),
        previous,
      ),
    /新加入/,
  );
  assert.throws(
    () =>
      enforceReviewTags(
        make([{ id: "renamed", url: "old", tagIds: ["pending-review"] }]),
        previous,
      ),
    /新加入/,
  );
});
test("new resources can be reviewed and re-tagged without changing older resources", () => {
  const data = make([{ id: "new", url: "new", tagIds: ["pending-review"] }]);
  enforceReviewTags(data, make([]));
  assert.equal(data.videos[0].reviewEligible, true);
  const reviewed = structuredClone(data);
  reviewed.videos[0].tagIds = [];
  enforceReviewTags(reviewed, data);
  assert.equal(reviewed.videos[0].reviewEligible, true);
  enforceReviewTags(data, reviewed);
  assert.ok(data.videos[0].tagIds.includes("pending-review"));
  const invalid = make([]);
  invalid.tracks = [{ tagIds: ["pending-review"] }];
  assert.throws(() => enforceReviewTags(invalid, null), /新加入/);
});
