import test from "node:test";
import assert from "node:assert/strict";
import { changePassword } from "../../dist/domains/accounts/service.js";
const pool = {
  async query() {
    return { rows: [{ id: "test", username: "test" }] };
  },
  async connect() {
    throw new Error("validated");
  },
};
test("new password permits short and 128 character values, rejects 129 with requested message", async () => {
  for (const value of ["a", "123456", "x".repeat(128), "彩".repeat(128)])
    await assert.rejects(
      changePassword(pool, "token", "old", value),
      /validated/,
    );
  await assert.rejects(
    changePassword(pool, "token", "old", "x".repeat(129)),
    /请输入128位以内的密码/,
  );
  await assert.rejects(
    changePassword(pool, "token", "old", ""),
    /请输入新密码/,
  );
});
