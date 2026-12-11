import test from "node:test";
import assert from "node:assert/strict";
import { buildVisitorCookie } from "@atlas/bilibili";
test("existing buvid3 still fills missing buvid4 and preserves server b_nut", async () => {
  let sent;
  const cookie = await buildVisitorCookie(
    ["buvid3=existing; Path=/", "b_nut=100; Path=/"],
    async (value) => {
      sent = value;
      return { b_3: "replacement", b_4: "new-four" };
    },
  );
  assert.equal(sent, "buvid3=existing; b_nut=100");
  assert.equal(cookie, "buvid3=existing; b_nut=100; buvid4=new-four");
});
test("complete cookies require no extra request and duplicate names are collapsed", async () => {
  const cookie = await buildVisitorCookie(
    [
      "buvid3=three",
      "buvid4=four",
      "b_nut=old",
      "b_nut=100",
      "bili_ticket=existing",
    ],
    () => {
      throw new Error("Unnecessary request");
    },
  );
  assert.equal(
    cookie,
    "buvid3=three; buvid4=four; b_nut=100; bili_ticket=existing",
  );
});
test("fresh session fills both identifiers and adds b_nut only if absent", async () => {
  assert.equal(
    await buildVisitorCookie(
      [],
      async () => ({ b_3: "three", b_4: "four" }),
      () => 123000,
    ),
    "buvid3=three; buvid4=four; b_nut=123",
  );
  assert.equal(
    await buildVisitorCookie(
      ["buvid3=three"],
      async () => null,
      () => 123000,
    ),
    "buvid3=three; b_nut=123",
  );
});
