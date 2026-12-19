// 标签列表规则检查：不自动拆分分隔符、去重、顺序调整、字数与数量上限、多行粘贴压成单段。
import assert from "node:assert/strict";
import test from "node:test";
import {
  TAG_MAX_ITEMS,
  TAG_MAX_LENGTH,
  appendTag,
  flattenPastedText,
  moveTag,
  normalizeTagList,
} from "../src/domain/library/tag-list.ts";

test("输入含顿号、斜杠或双引号时整段作为一项，不自动拆分", () => {
  const first = appendTag([], "  ハロー、ハッピーワールド！  ");
  assert.equal(first.status, "added");
  assert.deepEqual(first.items, ["ハロー、ハッピーワールド！"]);

  const second = appendTag(first.items, "Poppin'Party / Roselia");
  assert.equal(second.status, "added");
  assert.deepEqual(second.items, [
    "ハロー、ハッピーワールド！",
    "Poppin'Party / Roselia",
  ]);

  const third = appendTag(second.items, '1/3の純情な感情 "Ver."');
  assert.equal(third.status, "added");
  assert.deepEqual(third.items[2], '1/3の純情な感情 "Ver."');
});

test("重复项不重复加入并返回已有位置；空文本忽略", () => {
  const empty = appendTag(["Roselia"], "   ");
  assert.equal(empty.status, "empty");

  const dup = appendTag(["Poppin'Party", "Roselia"], " Poppin'Party ");
  assert.equal(dup.status, "duplicate");
  assert.equal(dup.index, 0);
  assert.deepEqual(dup.items, ["Poppin'Party", "Roselia"]);
});

test("超过单条字数上限或条数上限时拦截，不丢弃原有列表", () => {
  const exact = appendTag([], "a".repeat(TAG_MAX_LENGTH));
  assert.equal(exact.status, "added");

  const tooLong = appendTag([], "a".repeat(TAG_MAX_LENGTH + 1));
  assert.equal(tooLong.status, "too-long");
  assert.deepEqual(tooLong.items, []);

  const full = Array.from({ length: TAG_MAX_ITEMS }, (_, i) => `项${i + 1}`);
  const over = appendTag(full, "额外一项");
  assert.equal(over.status, "limit");
  assert.equal(over.items.length, TAG_MAX_ITEMS);
});

test("演唱者顺序调整、多行粘贴压平与列表规范化", () => {
  assert.deepEqual(moveTag(["A", "B", "C"], 2, 0), ["C", "A", "B"]);
  assert.deepEqual(moveTag(["A", "B", "C"], 0, 2), ["B", "C", "A"]);
  assert.equal(
    flattenPastedText("第一行\r\n第二行\n\n第三行"),
    "第一行 第二行 第三行",
  );
  assert.deepEqual(normalizeTagList([" 甲 ", "", "乙", "甲", "丙"]), [
    "甲",
    "乙",
    "丙",
  ]);
});
