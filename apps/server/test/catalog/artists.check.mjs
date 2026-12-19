// 演唱者表的行为检查：名字加别名，和歌曲只靠名字对上。数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";

async function setup() {
  const db = await openTestDatabase();
  for (const [name, role, token] of [
    ["editor", "trusted", "editor-token"],
    ["member", "user", "member-token"],
  ]) {
    const id = randomUUID();
    await db.query("INSERT INTO profiles(id,username,role) VALUES($1,$2,$3)", [
      id,
      name,
      role,
    ]);
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(token), id],
    );
  }
  await bindTestAccount(db, "member");
  const api = createTestApp(db);
  const request = async (method, url, body, headers = {}) => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : null,
    };
  };
  const as = (token) => (method, url, body) =>
    request(method, url, body, { Cookie: "__Host-atlas_session=" + token });
  const editor = as("editor-token");
  const save = (changes, who = editor) => who("POST", "/changes", { changes });
  const artists = async () => (await request("GET", "/library")).body.artists;
  return {
    db,
    api,
    request,
    editor,
    member: as("member-token"),
    save,
    artists,
  };
}

test("演唱者能建、改、删；公开曲库带上整张表，删掉一行不影响署这个名字的歌", async (t) => {
  const { db, save, artists, editor } = await setup();
  t.after(() => db.end());
  const created = await save([
    {
      type: "song.create",
      id: "s_saaya",
      data: { title: "曲", artists: ["沙綾"] },
    },
    {
      type: "artist.create",
      id: "a_saaya",
      data: {
        name: " 沙綾 ",
        aliases: ["山吹沙綾", "大橋彩香", "山吹沙綾", ""],
      },
    },
  ]);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const [record] = created.body.records.slice(1);
  assert.deepEqual(
    { id: record.id, name: record.name, aliases: record.aliases },
    { id: "a_saaya", name: "沙綾", aliases: ["山吹沙綾", "大橋彩香"] },
    "名字去首尾空白，别名去空项和重复",
  );
  assert.deepEqual(
    (await artists()).map(({ id, name, aliases }) => ({ id, name, aliases })),
    [{ id: "a_saaya", name: "沙綾", aliases: ["山吹沙綾", "大橋彩香"] }],
  );

  const updated = await save([
    {
      type: "artist.update",
      id: "a_saaya",
      expected: record.updatedAt,
      data: { aliases: ["大橋彩香"] },
    },
  ]);
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.deepEqual((await artists())[0].aliases, ["大橋彩香"]);
  assert.notEqual(updated.body.records[0].updatedAt, record.updatedAt);

  // 不带 id 新建时由服务器分配 a_ 开头的编号
  const generated = await save([
    { type: "artist.create", data: { name: "香澄", aliases: [] } },
  ]);
  assert.match(generated.body.records[0].id, /^a_[a-z0-9]{16}$/);

  const removed = await save([
    {
      type: "artist.delete",
      id: "a_saaya",
      expected: updated.body.records[0].updatedAt,
    },
  ]);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body.records, [{ id: "a_saaya", updatedAt: null }]);
  assert.deepEqual(
    (await artists()).map((artist) => artist.name),
    ["香澄"],
  );
  const song = (await editor("GET", "/library?all=1")).body.songs.find(
    (item) => item.id === "s_saaya",
  );
  assert.deepEqual(song.artists, ["沙綾"], "歌上的演唱者不受影响");
  const history = await editor("GET", "/audit?entity=artist&id=a_saaya");
  assert.deepEqual(
    history.body.map((row) => row.action),
    ["delete", "update", "create"],
  );
});

test("名字忽略大小写、全半角和空白判重；同一批里可以交换两行的名字", async (t) => {
  const { db, save, artists } = await setup();
  t.after(() => db.end());
  assert.equal(
    (
      await save([
        { type: "artist.create", id: "a_one", data: { name: "唐 可可" } },
        { type: "artist.create", id: "a_two", data: { name: "Liella!" } },
      ])
    ).status,
    200,
  );
  for (const name of ["唐可可", "唐　可可", "ＬＩＥＬＬＡ！", "liella!"]) {
    const duplicate = await save([
      { type: "artist.create", data: { name: "别的" } },
      { type: "artist.create", data: { name } },
    ]);
    assert.equal(duplicate.status, 409, name);
    assert.equal(duplicate.body.code, "ARTIST_NAME_EXISTS", name);
    assert.equal(duplicate.body.index, 1, name);
  }
  const renamed = await save([
    { type: "artist.update", id: "a_one", data: { name: "liella!" } },
  ]);
  assert.equal(renamed.status, 409);
  assert.equal(renamed.body.code, "ARTIST_NAME_EXISTS");
  assert.equal(renamed.body.index, 0);
  assert.equal((await artists()).length, 2, "被拒的整批不写入");

  const swapped = await save([
    { type: "artist.update", id: "a_one", data: { name: "Liella!" } },
    { type: "artist.update", id: "a_two", data: { name: "唐 可可" } },
  ]);
  assert.equal(swapped.status, 200, JSON.stringify(swapped.body));
  assert.deepEqual(
    Object.fromEntries((await artists()).map((a) => [a.id, a.name])),
    { a_one: "Liella!", a_two: "唐 可可" },
  );
  // 别名不参与判重：两行可以有同一个别名
  assert.equal(
    (
      await save([
        {
          type: "artist.update",
          id: "a_one",
          data: { aliases: ["伊达さゆり"] },
        },
        {
          type: "artist.update",
          id: "a_two",
          data: { aliases: ["伊达さゆり"] },
        },
      ])
    ).status,
    200,
  );
});

test("改动基于旧版本时被拒；格式不对的名字和别名被拒", async (t) => {
  const { db, save, artists } = await setup();
  t.after(() => db.end());
  const created = await save([
    { type: "artist.create", id: "a_one", data: { name: "燈", aliases: [] } },
  ]);
  const stamp = created.body.records[0].updatedAt;
  await save([
    { type: "artist.update", id: "a_one", data: { aliases: ["羊宮妃那"] } },
  ]);
  for (const change of [
    {
      type: "artist.update",
      id: "a_one",
      expected: stamp,
      data: { name: "高松燈" },
    },
    { type: "artist.delete", id: "a_one", expected: stamp },
  ]) {
    const stale = await save([change]);
    assert.equal(stale.status, 409, change.type);
    assert.equal(stale.body.code, "STALE", change.type);
  }
  assert.deepEqual(
    (await artists()).map(({ name, aliases }) => [name, aliases]),
    [["燈", ["羊宮妃那"]]],
  );
  for (const data of [
    {},
    { name: "" },
    { name: "x".repeat(201) },
    { name: "甲", aliases: Array.from({ length: 51 }, (_, i) => "别名" + i) },
    { name: "甲", aliases: ["x".repeat(201)] },
    { name: "甲", unknown: 1 },
  ])
    assert.equal(
      (await save([{ type: "artist.create", data }])).status,
      400,
      JSON.stringify(data).slice(0, 60),
    );
  assert.equal(
    (
      await save([
        {
          type: "artist.create",
          data: {
            name: "甲",
            aliases: Array.from({ length: 50 }, (_, i) => "别名" + i),
          },
        },
      ])
    ).status,
    200,
    "50 项别名可以",
  );
  assert.equal(
    (
      await save([
        { type: "artist.update", id: "a_none", data: { name: "乙" } },
      ])
    ).status,
    404,
  );
});

test("和分类一样只有能整理曲库的账号能改；普通账号和 API Key 被拒且不写入", async (t) => {
  const { db, save, member, editor, request, artists } = await setup();
  t.after(() => db.end());
  await save([{ type: "artist.create", id: "a_one", data: { name: "燈" } }]);
  for (const change of [
    { type: "artist.create", data: { name: "愛音" } },
    { type: "artist.update", id: "a_one", data: { aliases: ["羊宮妃那"] } },
    { type: "artist.delete", id: "a_one" },
  ]) {
    const denied = await save([change], member);
    assert.equal(denied.status, 403, change.type);
    assert.equal(denied.body.code, "CURATE_FORBIDDEN", change.type);
  }
  // 后台签 Key 要管理员，这里直接写一把整理曲库的 Key
  await db.query("UPDATE profiles SET role='admin' WHERE username='editor'");
  const key = (
    await editor("POST", "/keys", { name: "整理", scopes: ["curate"] })
  ).body.token;
  const byKey = await request(
    "POST",
    "/changes",
    { changes: [{ type: "artist.create", data: { name: "愛音" } }] },
    { Authorization: "Bearer " + key },
  );
  assert.equal(byKey.status, 403);
  assert.equal(byKey.body.code, "KEY_FORBIDDEN");
  assert.deepEqual(
    (await artists()).map(({ name, aliases }) => [name, aliases]),
    [["燈", []]],
  );
});

test("增量同步：有演唱者改动时整张表重发，没有时为 null；删除演唱者让客户端重读", async (t) => {
  const { db, save, request } = await setup();
  t.after(() => db.end());
  await save([{ type: "song.create", data: { title: "曲", artists: ["燈"] } }]);
  const delta = async (from) => {
    const r = await request(
      "GET",
      "/library/delta?" +
        new URLSearchParams({ since: from.version, epoch: from.epoch }),
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const start = (await request("GET", "/library")).body;
  await save([
    { type: "song.create", data: { title: "曲二", artists: ["燈"] } },
  ]);
  assert.equal((await delta(start)).artists, null);

  const before = (await request("GET", "/library")).body;
  const created = await save([
    {
      type: "artist.create",
      id: "a_one",
      data: { name: "燈", aliases: ["羊宮妃那"] },
    },
  ]);
  const changed = await delta(before);
  assert.equal(changed.mode, "delta");
  assert.deepEqual(
    changed.artists.map(({ id, name, aliases }) => ({ id, name, aliases })),
    [{ id: "a_one", name: "燈", aliases: ["羊宮妃那"] }],
  );

  const beforeDelete = (await request("GET", "/library")).body;
  await save([
    {
      type: "artist.delete",
      id: "a_one",
      expected: created.body.records[0].updatedAt,
    },
  ]);
  assert.equal((await delta(beforeDelete)).mode, "reset");
});
