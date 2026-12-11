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
  await assert.rejects(
    changePassword(db, session.access_token, current, "x".repeat(129)),
    /请输入128位以内的密码/,
  );
  await assert.rejects(
    changePassword(db, session.access_token, current, ""),
    /请输入新密码/,
  );
  await assert.rejects(
    changePassword(db, session.access_token, current, current),
    {
      status: 400,
      message: "新密码不能与当前密码相同",
    },
  );
  assert.equal((await loginUser(db, username, current)).username, username);
});
