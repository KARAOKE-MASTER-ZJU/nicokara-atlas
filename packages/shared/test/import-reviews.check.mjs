import test from "node:test";
import assert from "node:assert/strict";
import { importReviewLabel } from "../src/rules/import-reviews.ts";

test("预览遇到未识别的旧原因时显示人工核对提示", () => {
  assert.equal(importReviewLabel("old_catalog_reason"), "需人工核对");
});
