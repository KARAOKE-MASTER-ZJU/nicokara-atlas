import test from "node:test";
import assert from "node:assert/strict";
import {
  changePassword,
  loginUser,
  registerUser,
} from "../../dist/modules/accounts/service.js";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

test("short and 128-character passwords work for login, and invalid changes preserve the current password", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  const username = "改密用户";
  let current = "initial";
  let session = await registerUser(db, username, current);
  for (const password of ["a", "123456", "x".repeat(128), "🎵".repeat(128)]) {
    await changePassword(db, session.access_token, current, password);
    session = await loginUser(db, username, password);
    assert.equal(session.username, username);
    current = password;
  }
  // 改密失败都是参数错误；提示文案不是契约，只看状态码与当前的密码是否还在
  await assert.rejects(
    changePassword(db, session.access_token, current, "x".repeat(129)),
    { status: 400 },
    "超过 128 位的密码被拒绝",
  );
  await assert.rejects(
    changePassword(db, session.access_token, current, ""),
    { status: 400 },
    "空密码被拒绝",
  );
  await assert.rejects(
    changePassword(db, session.access_token, current, current),
    { status: 400 },
    "新旧密码相同被拒绝",
  );
  assert.equal((await loginUser(db, username, current)).username, username);
});
