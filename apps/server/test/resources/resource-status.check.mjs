import test from "node:test";
import assert from "node:assert/strict";
import {
  enforceResourceStatus,
  resourceUnavailable,
} from "../../dist/modules/library/availability.js";
import { resourceCheckEligible } from "../../dist/modules/resources/checks/selection.js";
import { applyResourceInspection } from "../../dist/modules/resources/checks/inspection.js";
import { vocalEligible } from "../../dist/domains/vocal/classification.js";
const checked = "2026-10-11T08:00:00.000Z";

test("owner-only resources allow rechecks, other unavailable resources do not", () => {
  const cases = [
    [undefined, false],
    [null, false],
    [{ tagIds: [] }, true],
    [{ available: false }, false],
    [{ tagIds: ["resource-unavailable"] }, false],
    [{ resourceCheck: { status: "unavailable" } }, false],
    [{ available: false, resourceCheck: { reasonCode: "owner_only" } }, true],
    [
      {
        tagIds: ["resource-unavailable"],
        resourceCheck: { reasonCode: "owner_only" },
      },
      true,
    ],
    [
      { resourceCheck: { status: "unavailable", reasonCode: "owner_only" } },
      true,
    ],
    [{ available: false, resourceCheck: { reasonCode: "deleted" } }, false],
  ];
  for (const [video, expected] of cases) {
    assert.equal(resourceCheckEligible(video), expected);
  }
  const privateVideo = cases[6][0];
  assert.equal(resourceUnavailable(privateVideo), true);
});
test("unavailable resources remove vocal labels, retain other labels and first detection time", () => {
  const data = {
    tags: [{ id: "resource-unavailable", category: "人声" }],
    videos: [
      {
        id: "v",
        available: false,
        tagIds: [
          "on",
          "off",
          "vocal-unmarked",
          "vocal-pending-confirmation",
          "custom",
        ],
        resourceCheck: { checkedAt: checked },
      },
    ],
  };
  enforceResourceStatus(data, "2026-10-12T08:00:00.000Z");
  assert.deepEqual(data.videos[0].tagIds, ["custom", "resource-unavailable"]);
  assert.equal(data.videos[0].resourceCheck.unavailableAt, checked);
  assert.equal(data.tags[0].category, "资源状态");
  enforceResourceStatus(data, "2026-10-13T08:00:00.000Z");
  assert.equal(data.videos[0].resourceCheck.unavailableAt, checked);
  assert.equal(
    vocalEligible({ tagIds: ["resource-unavailable", "vocal-unmarked"] }),
    false,
  );
});
test("checks preserve first unavailable time and recovery removes unavailable state", () => {
  const data = { tags: [], videos: [{ id: "v", url: "u", tagIds: ["on"] }] },
    item = { resources: [{ videoId: "v", url: "u", page: 1 }] };
  applyResourceInspection(
    data,
    item,
    { available: false, reason: "Missing" },
    checked,
  );
  assert.deepEqual(data.videos[0].tagIds, ["resource-unavailable"]);
  applyResourceInspection(
    data,
    item,
    { available: false, reason: "Missing" },
    "2026-10-12T08:00:00.000Z",
  );
  assert.equal(data.videos[0].resourceCheck.unavailableAt, checked);
  applyResourceInspection(data, item, {
    available: true,
    pages: [{ page: 1, cid: 1 }],
  });
  assert.equal(data.videos[0].available, true);
  assert.equal(data.videos[0].resourceCheck.unavailableAt, undefined);
  assert.deepEqual(data.videos[0].tagIds, []);
});
test("owner-only resources retain their reason and upstream status", () => {
  const data = {
    tags: [],
    videos: [
      {
        id: "v",
        title: "Private video",
        url: "https://example.com",
        available: false,
        tagIds: ["on"],
        resourceCheck: {
          checkedAt: checked,
          reasonCode: "owner_only",
          upstreamCode: 62012,
          reason: "UP 主设置为仅自己可见",
        },
      },
    ],
  };
  enforceResourceStatus(data);
  assert.equal(data.videos[0].resourceCheck.reasonCode, "owner_only");
  assert.equal(data.videos[0].resourceCheck.upstreamCode, 62012);
});
