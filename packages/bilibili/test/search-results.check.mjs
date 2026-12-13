import test from "node:test";
import assert from "node:assert/strict";
import { readSearchPage } from "@atlas/bilibili";
test("actual API page beyond numPages without result is exhausted, not a failure", () => {
  assert.deepEqual(
    readSearchPage({ page: 2, numPages: 1, numResults: 10 }, 2),
    { rows: [], finished: true },
  );
  assert.deepEqual(readSearchPage({ page: 1, numPages: 0, numResults: 0 }, 1), {
    rows: [],
    finished: true,
  });
});
test("last nonempty page completes pagination; unknown missing result stays an error", () => {
  const rows = [{ bvid: "BVtest" }];
  assert.deepEqual(
    readSearchPage({ result: rows, numPages: 1, numResults: 10 }, 1),
    { rows, finished: true },
  );
  assert.deepEqual(
    readSearchPage({ result: rows, numPages: 3, numResults: 50 }, 1),
    { rows, finished: false },
  );
  assert.throws(
    () => readSearchPage({ v_voucher: "voucher" }, 1),
    /未返回结果/,
  );
  assert.throws(
    () => readSearchPage({ page: 1, numPages: 3, numResults: 50 }, 1),
    /未返回结果/,
  );
});
