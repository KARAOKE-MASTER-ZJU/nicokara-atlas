// 曲库接口的行为检查：只看接口返回与读回来的数据，不看内部怎么查库。
// 数据库用内存 PostgreSQL（PGlite），建库走与服务启动相同的迁移入口。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { readExcluded } from "../../dist/modules/catalog/review.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { parseCatalog } from "../../../web/src/domain/catalog/snapshot.ts";
import { mergeCatalogDelta } from "../../../web/src/domain/catalog/delta.ts";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";

async function setup(options = {}) {
  const db = await openTestDatabase();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,role) VALUES($1,'editor','admin')",
    [profile],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("editor-token"), profile],
  );
  const member = randomUUID();
  await db.query("INSERT INTO profiles(id,username) VALUES($1,'member')", [
    member,
  ]);
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("member-token"), member],
  );
  await bindTestAccount(db, "member");
  const api = createTestApp(db, options);
  const call = async (method, url, body, signedIn = true) => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(signedIn
          ? {
              Cookie:
                "__Host-atlas_session=" +
                (signedIn === "member" ? "member-token" : "editor-token"),
            }
          : {}),
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const library = async (query = "") =>
    (await call("GET", "/library" + query, undefined, query !== "")).body;
  const save = (changes) => call("POST", "/changes", { changes });
  return { db, api, call, library, save };
}

const songOf = (doc, id) => doc.songs.find((song) => song.id === id);
const videoOf = (doc, id) => doc.videos.find((video) => video.id === id);

test("公开曲库并发读取共用快照，条件请求只在版本和 UP 主都没变时返回 304", async (t) => {
  const { db, api, save } = await setup();
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const get = (tag) =>
    api.inject({
      url: "/api/library",
      headers: tag ? { "if-none-match": tag } : {},
    });
  const connections = t.mock.method(db, "connect");
  const replies = await Promise.all(Array.from({ length: 5 }, () => get()));
  assert.equal(connections.mock.callCount(), 1, "并发冷读只打开一份曲库快照");
  const first = replies[0],
    tag = first.headers.etag;
  assert.ok(replies.every((r) => r.body === first.body));
  assert.match(tag, /^W\/"[^"]+"$/);
  assert.ok(first.json().epoch);
  assert.equal(first.headers["cache-control"], "no-cache");
  for (const value of [tag, '"old", ' + tag.slice(2), "*"]) {
    const hit = await get(value);
    assert.equal(hit.statusCode, 304);
    assert.equal(hit.body, "");
    assert.equal(hit.headers.etag, tag);
  }
  assert.equal((await get()).body, first.body);
  assert.equal(connections.mock.callCount(), 1, "复验和命中都不重读全表");
  const admin = await api.inject({
    url: "/api/library?all=1",
    headers: {
      cookie: "__Host-atlas_session=editor-token",
      "if-none-match": tag,
    },
  });
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.headers["cache-control"], "no-store");
  assert.equal(admin.headers.etag, undefined);
  assert.equal(
    (
      await api.inject({
        url: "/api/library?all=1",
        headers: { "if-none-match": tag },
      })
    ).statusCode,
    401,
  );

  await save([{ type: "song.create", id: "s_cache", data: { title: "群青" } }]);
  const changed = await get(tag);
  assert.equal(changed.json().songs[0].title, "群青");
  const stamp = changed.json().songs[0].updatedAt;
  const noop = await save([
    {
      type: "song.update",
      id: "s_cache",
      expected: stamp,
      data: { title: "群青" },
    },
  ]);
  assert.equal(noop.body.records[0].updatedAt, stamp);
  assert.equal((await get(changed.headers.etag)).statusCode, 304);
  await db.query("INSERT INTO uploaders(mid,name) VALUES(101,'字幕组')");
  const renamed = await get(changed.headers.etag);
  assert.equal(renamed.json().version, changed.json().version);
  assert.equal(renamed.json().uploaders[0].name, "字幕组");
  assert.ok(renamed.json().uploadersUpdatedAt);
  assert.notEqual(renamed.headers.etag, changed.headers.etag);
  await db.query("UPDATE catalog_meta SET epoch=gen_random_uuid()::text");
  assert.notEqual(
    (await get(renamed.headers.etag)).json().epoch,
    first.json().epoch,
  );
});

test("增量按当前公开状态返回完整记录、删除编号和独立改名的 UP 主", async (t) => {
  const { api, db, library, save } = await setup();
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const delta = async (snapshot) => {
    const q = new URLSearchParams({
      since: snapshot.version,
      epoch: snapshot.epoch,
    });
    if (snapshot.uploadersUpdatedAt)
      q.set("uploadersSince", snapshot.uploadersUpdatedAt);
    const r = await api.inject({ url: "/api/library/delta?" + q });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers["cache-control"], "no-store");
    return r.json();
  };
  const write = async (changes) => {
    const r = await save(changes);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const empty = await library();
  await db.query("INSERT INTO uploaders(mid,name) VALUES(12,'字幕组')");
  await write([
    { type: "category.create", id: "c_a", data: { name: "企划" } },
    {
      type: "song.create",
      id: "s_a",
      data: { title: "歌", categoryIds: ["c_a"] },
    },
    {
      type: "video.create",
      id: "v_a",
      data: {
        bvid: "BV1xx411c7mD",
        cid: 11,
        page: 1,
        title: "甲",
        uploaderMid: 12,
      },
    },
    {
      type: "video.create",
      id: "v_b",
      data: { bvid: "BV1xx411c7mD", cid: 12, page: 2, title: "乙" },
    },
    {
      type: "video.create",
      id: "v_c",
      data: { bvid: "BV1xx411c7mD", cid: 13, page: 3, title: "丙" },
    },
  ]);
  const first = await library(),
    added = await delta(empty);
  assert.equal(added.mode, "delta");
  assert.deepEqual(added.upsertedSongs, first.songs);
  assert.deepEqual(added.upsertedVideos, first.videos);
  assert.deepEqual(added.categories, first.categories);
  assert.deepEqual(added.uploaders, first.uploaders);
  await write([
    { type: "song.update", id: "s_a", data: { status: "excluded" } },
    { type: "video.update", id: "v_a", data: { status: "pending" } },
    { type: "video.update", id: "v_b", data: { status: "rejected" } },
    { type: "video.delete", id: "v_c" },
  ]);
  const hidden = await delta(first);
  assert.deepEqual(hidden.removedVideoIds, ["v_a", "v_b", "v_c"]);
  assert.deepEqual(hidden.removedSongIds, ["s_a"]);
  assert.deepEqual(hidden.upsertedVideos, []);
  assert.equal(hidden.categories, null);
  await write([
    { type: "video.update", id: "v_a", data: { status: "reviewed" } },
    { type: "video.update", id: "v_a", data: { note: "最后一次" } },
    {
      type: "song.update",
      id: "s_a",
      data: { status: "active", categoryIds: [] },
    },
  ]);
  const restored = await delta(hidden),
    full = await library();
  assert.deepEqual(restored.upsertedVideos, full.videos);
  assert.deepEqual(restored.upsertedSongs, full.songs);
  assert.deepEqual(restored.uploaders, full.uploaders);
  await db.query(
    "UPDATE uploaders SET name='新名字',updated_at=clock_timestamp() WHERE mid=12",
  );
  const renamed = await delta(restored);
  assert.equal(renamed.version, restored.version);
  assert.deepEqual(renamed.uploaders, (await library()).uploaders);
  assert.deepEqual((await delta(renamed)).uploaders, []);
  await write([{ type: "category.delete", id: "c_a" }]);
  assert.equal((await delta(renamed)).mode, "reset");
  const afterCategory = await library();
  await write([{ type: "song.delete", id: "s_a" }]);
  assert.equal((await delta(afterCategory)).mode, "reset");
});

test("网页按增量合并后和整份重读一致：新增、隐藏、改名和放回原位都对得上", async (t) => {
  const { api, db, library, save } = await setup();
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const write = async (changes) => {
    const r = await save(changes);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const video = (n) => ({
    type: "video.create",
    id: "v_" + n,
    data: { bvid: "BV1xx411c7mD", cid: n, page: n, title: "曲" + n },
  });
  const update = (n, data) => ({ type: "video.update", id: "v_" + n, data });
  await write([
    video(1),
    video(2),
    video(3),
    video(4),
    update(2, { status: "pending" }),
  ]);
  const saved = await library();
  await write([
    video(5),
    update(1, { status: "rejected" }),
    update(3, { title: "改过" }),
    update(2, { status: "reviewed" }),
  ]);
  const response = await api.inject({
    url:
      "/api/library/delta?" +
      new URLSearchParams({ since: saved.version, epoch: saved.epoch }),
  });
  const delta = response.json();
  assert.equal(delta.mode, "delta");
  const merged = mergeCatalogDelta(parseCatalog(saved), delta);
  assert.ok(merged, "网页能合并这份增量");
  assert.deepEqual(merged, parseCatalog(await library()));
});

test("增量游标无效或落后超过上限条日志时要求重新读库", async (t) => {
  const { db, api, library } = await setup({ deltaMaxChanges: 3 });
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const { epoch } = await library();
  const mode = async (since, e = epoch) => {
    const response = await api.inject({
      url: "/api/library/delta?" + new URLSearchParams({ since, epoch: e }),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().mode;
  };
  for (const since of ["", "-1", "1.2", "0x1", "1", "99999999999999999999"])
    assert.equal(await mode(since), "reset");
  assert.equal(await mode("0", "other"), "reset");
  await db.query(`INSERT INTO audit_log(actor,action,entity,entity_id)
    SELECT 'system','update','video','v_one' FROM generate_series(1,4)`);
  assert.equal(await mode("1"), "delta", "落后 3 条，正好在上限内");
  assert.equal(await mode("0"), "reset", "落后 4 条，超过上限");
  await db.query("DELETE FROM audit_log WHERE id=3");
  assert.equal(await mode("3"), "reset", "不存在的版本不用于合并");
});

test("anyone can read the library; only signed-in editors can change it", async () => {
  const { db, call, library } = await setup();
  try {
    const empty = await library();
    assert.deepEqual(empty.songs, []);
    assert.deepEqual(empty.categories, [], "no built-in categories");
    const anonymous = await call(
      "POST",
      "/songs",
      { title: "Anonymous" },
      false,
    );
    assert.equal(anonymous.status, 401);
    assert.deepEqual((await library()).songs, []);
  } finally {
    await db.end();
  }
});

test("songs, videos and categories written through the API read back with their links", async () => {
  const { db, save, library } = await setup();
  try {
    const before = await library();
    const saved = await save([
      {
        type: "category.create",
        id: "c_series",
        data: { name: "MyGO" },
      },
      {
        type: "song.create",
        id: "s_haruhikage",
        data: {
          title: "春日影",
          artists: [" MyGO!!!!! ", "", "Roselia", "MyGO!!!!!"],
          categoryIds: ["c_series"],
        },
      },
      {
        type: "video.create",
        id: "v_one",
        data: {
          bvid: "BV1xx411c7mD",
          cid: 1002,
          page: 2,
          title: "【KTV】春日影",
          songId: "s_haruhikage",
          vocal: "off",
        },
      },
    ]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const doc = await library();
    assert.notEqual(doc.version, before.version);
    assert.deepEqual(saved.body.records, [
      doc.categories[0],
      doc.songs[0],
      doc.videos[0],
    ]);
    assert.equal(saved.body.version, doc.version);
    assert.deepEqual(
      { ...songOf(doc, "s_haruhikage"), updatedAt: undefined },
      {
        id: "s_haruhikage",
        title: "春日影",
        artists: ["MyGO!!!!!", "Roselia"],
        aliases: [],
        keywords: [],
        groupId: null,
        note: "",
        status: "active",
        categoryIds: ["c_series"],
        updatedAt: undefined,
      },
    );
    const video = videoOf(doc, "v_one");
    assert.equal(video.songId, "s_haruhikage");
    assert.equal(video.page, 2);
    assert.equal(video.vocal, "off");
  } finally {
    await db.end();
  }
});

test("演唱者字段只接受长度和数量在限制内的署名数组", async () => {
  const { db, save, library } = await setup();
  try {
    for (const artists of [
      "甲",
      ["甲".repeat(201)],
      Array.from({ length: 51 }, (_, i) => "演唱者" + i),
    ]) {
      const result = await save([
        {
          type: "song.create",
          id: "s_invalid",
          data: { title: "合唱", artists },
        },
      ]);
      assert.equal(result.status, 400);
    }
    assert.deepEqual((await library()).songs, []);
  } finally {
    await db.end();
  }
});

test("a batch either fully applies or leaves the library untouched", async () => {
  const { db, save, library } = await setup();
  try {
    const failed = await save([
      { type: "song.create", id: "s_kept_out", data: { title: "A" } },
      {
        type: "song.create",
        data: { title: "B", categoryIds: ["no-such-category"] },
      },
    ]);
    assert.equal(failed.status, 400);
    assert.equal(failed.body.code, "CATEGORY_MISSING");
    assert.deepEqual((await library()).songs, []);
  } finally {
    await db.end();
  }
});

test("分类名和别名全库唯一，保存时指出重名的分类", async () => {
  const { db, call, save, library } = await setup();
  try {
    const initial = await save([
      {
        type: "category.create",
        id: "c_live",
        data: { name: "Live", aliases: ["舞台", "ΟΣ", "İ"] },
      },
      { type: "category.create", id: "c_project", data: { name: "企划" } },
    ]);
    assert.equal(initial.status, 200);
    const before = (await library()).categories;
    const attempts = [
      [
        "POST",
        "/categories",
        { name: "　ＬＩＶＥ　", parentId: "c_project" },
        "Live",
      ],
      ["POST", "/categories", { name: "舞台" }, "Live"],
      ["POST", "/categories", { name: "ος" }, "Live"],
      ["POST", "/categories", { name: "i\u0307" }, "Live"],
      ["PATCH", "/categories/c_project", { aliases: ["live"] }, "Live"],
      ["PATCH", "/categories/c_project", { aliases: ["舞台"] }, "Live"],
      ["PATCH", "/categories/c_project", { aliases: ["企划"] }, "企划"],
      [
        "PATCH",
        "/categories/c_project",
        { aliases: ["Project", "Project"] },
        "企划",
      ],
    ];
    for (const [method, path, fields, owner] of attempts) {
      const rejected = await call(method, path, fields);
      assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
      assert.ok(rejected.body.message.includes(owner), rejected.body.message);
    }
    assert.deepEqual((await library()).categories, before);
  } finally {
    await db.end();
  }
});

test("整批改名后检查归属，支持互换名字和合并时保留旧名", async () => {
  const { db, save, library } = await setup();
  try {
    await save([
      { type: "category.create", id: "c_a", data: { name: "甲" } },
      {
        type: "category.create",
        id: "c_b",
        data: { name: "乙", aliases: ["Beta"] },
      },
    ]);
    const swapped = await save([
      { type: "category.update", id: "c_a", data: { name: "乙" } },
      { type: "category.update", id: "c_b", data: { name: "甲" } },
    ]);
    assert.equal(swapped.status, 200, JSON.stringify(swapped.body));
    assert.deepEqual(
      (await library()).categories.map(({ id, name }) => [id, name]),
      [
        ["c_a", "乙"],
        ["c_b", "甲"],
      ],
    );
    const merged = await save([
      { type: "category.update", id: "c_a", data: { aliases: ["甲", "Beta"] } },
      { type: "category.delete", id: "c_b" },
    ]);
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    assert.deepEqual(
      (await library()).categories.map(({ id, name, aliases }) => ({
        id,
        name,
        aliases,
      })),
      [{ id: "c_a", name: "乙", aliases: ["甲", "Beta"] }],
    );
  } finally {
    await db.end();
  }
});

test("an edit based on an outdated copy is rejected and does not overwrite", async () => {
  const { db, call, library } = await setup();
  try {
    await call("POST", "/songs", { id: "s_a", title: "Old" });
    const stale = songOf(await library(), "s_a").updatedAt;
    assert.equal(
      (await call("PATCH", "/songs/s_a", { expected: stale, title: "Mine" }))
        .status,
      200,
    );
    const conflict = await call("PATCH", "/songs/s_a", {
      expected: stale,
      title: "Theirs",
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "STALE");
    assert.equal(songOf(await library(), "s_a").title, "Mine");
  } finally {
    await db.end();
  }
});

test("a song keeps its videos: it can only be deleted once they are moved or removed", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "song.create", id: "s_b", data: { title: "B" } },
      {
        type: "video.create",
        id: "v_b",
        data: { bvid: "BV1yy411c7mD", cid: 1001, title: "B", songId: "s_b" },
      },
    ]);
    const blocked = await call("DELETE", "/songs/s_b", {});
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "SONG_HAS_VIDEOS");
    const ok = await save([
      { type: "video.update", id: "v_b", data: { songId: null } },
      { type: "song.delete", id: "s_b" },
    ]);
    assert.equal(ok.status, 200);
    const doc = await library();
    assert.equal(songOf(doc, "s_b"), undefined);
    assert.equal(videoOf(doc, "v_b").songId, null, "video stays, unattached");
  } finally {
    await db.end();
  }
});

test("删除导入的歌只隐藏并保留编号，手工建的真删；收藏都移除", async (t) => {
  const { db, call, save, library } = await setup();
  t.after(() => db.end());
  const video = (id, cid, songId, status = "reviewed") => ({
    type: "video.create",
    id,
    data: { bvid: "BV1yy411c7mD", cid, title: id, songId, status },
  });
  const imported = (id) => ({
    type: "song.create",
    id,
    data: { title: id, externalRef: "test:song:" + id },
  });
  await save([
    imported("s_import"),
    imported("s_waiting"),
    { type: "song.create", id: "s_manual", data: { title: "手工" } },
    video("v_shown", 1, "s_import"),
    video("v_rejected", 2, "s_import", "rejected"),
    video("v_pending", 3, "s_waiting", "pending"),
  ]);
  await call("POST", "/favorites/batch", {
    itemIds: ["s_import", "s_manual", "s_waiting"],
    enabled: true,
  });

  const removed = await save([
    { type: "video.delete", id: "v_shown" },
    { type: "song.delete", id: "s_import" },
    { type: "song.delete", id: "s_manual" },
  ]);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const all = await library("?all=1");
  assert.equal(songOf(all, "s_import").status, "excluded");
  assert.equal(songOf(all, "s_manual"), undefined);
  assert.equal(songOf(await library(), "s_import"), undefined);
  assert.equal(videoOf(all, "v_shown"), undefined);
  assert.equal(videoOf(all, "v_rejected").songId, "s_import");
  assert.deepEqual((await call("GET", "/favorites")).body, ["s_waiting"]);

  const blocked = await save([{ type: "song.delete", id: "s_waiting" }]);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "SONG_HAS_VIDEOS");
  assert.deepEqual((await call("GET", "/favorites")).body, ["s_waiting"]);
});

test("新建资源必须带 cid，同一 BV 下的同一 cid 只能收录一次", async () => {
  const { db, call } = await setup();
  try {
    const fields = { bvid: "BV1zz411c7mD", page: 1, title: "X" };
    for (const input of [fields, { ...fields, cid: null }]) {
      const invalid = await call("POST", "/videos", input);
      assert.equal(invalid.status, 400);
      assert.match(invalid.body.message, /cid/);
    }
    const first = { ...fields, cid: 6300000001 };
    assert.equal((await call("POST", "/videos", first)).status, 201);
    const again = await call("POST", "/videos", { ...first, page: 2 });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "VIDEO_EXISTS");
  } finally {
    await db.end();
  }
});

test("song history identifies updates and deleted songs recover their category links", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "category.create", id: "c_x", data: { name: "X" } },
      {
        type: "song.create",
        id: "s_c",
        data: { title: "Before", categoryIds: ["c_x"] },
      },
    ]);
    await call("PATCH", "/songs/s_c", { title: "After", categoryIds: [] });
    const history = (await call("GET", "/audit?entity=song&id=s_c")).body;
    assert.deepEqual(
      history.map((entry) => entry.action),
      ["update", "create"],
    );
    assert.equal(
      (
        await call("POST", "/admin/revert", {
          auditIds: [history[0].id],
          apply: true,
        })
      ).status,
      200,
    );
    let song = songOf(await library(), "s_c");
    assert.equal(song.title, "Before");
    assert.deepEqual(song.categoryIds, ["c_x"]);

    // 删除也能撤回，分类一并恢复
    await call("DELETE", "/songs/s_c", {});
    const deletion = (await call("GET", "/audit?entity=song&id=s_c")).body[0];
    assert.equal(deletion.action, "delete");
    await call("POST", "/admin/revert", {
      auditIds: [deletion.id],
      apply: true,
    });
    song = songOf(await library(), "s_c");
    assert.equal(song.title, "Before");
    assert.deepEqual(song.categoryIds, ["c_x"]);
  } finally {
    await db.end();
  }
});

test("deleting a category deletes its whole subtree and their song links", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "category.create", id: "c_y", data: { name: "Y" } },
      {
        type: "category.create",
        id: "c_y0",
        data: { name: "Y0", parentId: "c_y" },
      },
      {
        type: "category.create",
        id: "c_y1",
        data: { name: "Y1", parentId: "c_y", aliases: ["y-one"] },
      },
      {
        type: "category.create",
        id: "c_y2",
        data: { name: "Y2", parentId: "c_y1" },
      },
      { type: "category.create", id: "c_z", data: { name: "Z" } },
      {
        type: "song.create",
        id: "s_d",
        data: { title: "D", categoryIds: ["c_y", "c_y1", "c_y2", "c_z"] },
      },
      {
        type: "song.create",
        id: "s_e",
        data: { title: "E", categoryIds: ["c_y2"] },
      },
    ]);
    const removed = await call("DELETE", "/categories/c_y", {});
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const doc = await library();
    assert.deepEqual(
      doc.categories.map((c) => c.id),
      ["c_z"],
      "descendants are deleted with it",
    );
    assert.deepEqual(songOf(doc, "s_d").categoryIds, ["c_z"]);
    assert.deepEqual(songOf(doc, "s_e").categoryIds, []);
    assert.deepEqual(
      (await call("GET", "/audit?entity=category&id=c_y1")).body.map(
        (item) => item.action,
      ),
      ["create"],
      "only the deleted category gets an audit entry",
    );
    assert.equal(
      (await call("GET", "/audit?entity=category&id=c_y")).body[0].action,
      "delete",
    );
  } finally {
    await db.end();
  }
});

test("a category cannot be moved under itself or one of its descendants", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "category.create", id: "c_a", data: { name: "A" } },
      {
        type: "category.create",
        id: "c_b",
        data: { name: "B", parentId: "c_a" },
      },
      {
        type: "category.create",
        id: "c_c",
        data: { name: "C", parentId: "c_b" },
      },
    ]);
    for (const parentId of ["c_a", "c_c"]) {
      const cycle = await call("PATCH", "/categories/c_a", { parentId });
      assert.equal(cycle.status, 400, parentId);
      assert.equal(cycle.body.code, "CATEGORY_CYCLE");
    }
    const missing = await call("PATCH", "/categories/c_a", {
      parentId: "c_none",
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "CATEGORY_MISSING");
    assert.equal(
      (await library()).categories.find((c) => c.id === "c_a").parentId,
      null,
    );
    const moved = await call("PATCH", "/categories/c_c", { parentId: "c_a" });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(
      (await library()).categories.find((c) => c.id === "c_c").parentId,
      "c_a",
    );
  } finally {
    await db.end();
  }
});

test("categories go to the end of their level when created or moved; reorder records one level's order", async () => {
  const { db, call, save, library } = await setup();
  const level = async (parentId) =>
    (await library()).categories
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
      .map((c) => c.id);
  try {
    await save([
      { type: "category.create", id: "c_p", data: { name: "P" } },
      { type: "category.create", id: "c_q", data: { name: "Q" } },
      { type: "category.create", id: "c_r", data: { name: "R" } },
      {
        type: "category.create",
        id: "c_q1",
        data: { name: "Q1", parentId: "c_q" },
      },
    ]);
    assert.deepEqual(await level(null), ["c_p", "c_q", "c_r"]);
    const moved = await call("PATCH", "/categories/c_p", { parentId: "c_q" });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.deepEqual(
      await level("c_q"),
      ["c_q1", "c_p"],
      "moved in at the end",
    );

    const reordered = await save([
      { type: "category.reorder", parentId: null, ids: ["c_r"] },
      { type: "category.reorder", parentId: "c_q", ids: ["c_p", "c_q1"] },
    ]);
    assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
    assert.deepEqual(await level(null), ["c_r", "c_q"], "unlisted ones follow");
    assert.deepEqual(await level("c_q"), ["c_p", "c_q1"]);
    const history = (await call("GET", "/audit?entity=category&id=")).body;
    assert.deepEqual(
      history.map((item) => item.action),
      ["reorder"],
      "one entry for the whole top level",
    );
    assert.equal(
      (await call("GET", "/audit?entity=category&id=c_q1")).body.length,
      1,
      "siblings get no entry of their own",
    );

    for (const [change, code] of [
      [{ parentId: "c_q", ids: ["c_r"] }, "CATEGORY_LEVEL"],
      [{ parentId: "c_none", ids: ["c_r"] }, "CATEGORY_MISSING"],
    ]) {
      const rejected = await save([{ type: "category.reorder", ...change }]);
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.code, code);
    }
    assert.equal(
      (
        await save([
          { type: "category.reorder", parentId: null, ids: ["c_r", "c_r"] },
        ])
      ).status,
      400,
    );

    const result = await call("POST", "/admin/revert", {
      auditIds: [history[0].id],
      apply: true,
    });
    assert.equal(result.body.items[0].outcome, "unsupported");
    assert.deepEqual(await level(null), ["c_r", "c_q"]);
  } finally {
    await db.end();
  }
});

test("歌曲、资源和分类的站内 ID 各用自己的前缀", async (t) => {
  const { db, save, library } = await setup();
  t.after(() => db.end());
  const video = { title: "伴奏", bvid: "BV1pp411c7mD", cid: 1001 };
  assert.equal(
    (
      await save([
        { type: "song.create", id: "v_take", data: { title: "歌曲" } },
      ])
    ).status,
    400,
  );
  assert.equal(
    (await save([{ type: "video.create", id: "s_tune", data: video }])).status,
    400,
  );
  assert.equal(
    (
      await save([
        { type: "category.create", id: "s_group", data: { name: "企划" } },
      ])
    ).status,
    400,
  );
  const catalog = await library();
  assert.deepEqual(catalog.songs, []);
  assert.deepEqual(catalog.videos, []);
  assert.deepEqual(catalog.categories, []);
});

test("整首歌和单个版本可以一起收藏，删除目标会清掉各个收藏夹里的对应项", async (t) => {
  const { db, call, save } = await setup();
  t.after(() => db.end());
  const folder = randomUUID();
  assert.equal(
    (
      await save([
        { type: "song.create", id: "s_tune", data: { title: "整首歌" } },
        { type: "song.create", id: "s_keep", data: { title: "保留的歌" } },
        {
          type: "video.create",
          id: "v_take",
          data: {
            title: "伴奏版",
            bvid: "BV1pp411c7mD",
            cid: 1001,
            songId: "s_keep",
          },
        },
      ])
    ).status,
    200,
  );
  const writeFolder = async (command) => {
    const response = await call("POST", "/favorite-collections", command);
    assert.equal(response.status, 200);
  };
  async function checkFavorites(defaultIds, folderIds) {
    assert.deepEqual(
      (await call("GET", "/favorites")).body.toSorted(),
      [...new Set([...defaultIds, ...folderIds])].toSorted(),
    );
    const { collections } = (await call("GET", "/favorite-collections")).body;
    assert.deepEqual(
      collections.find((c) => c.id === "default").itemIds,
      defaultIds,
    );
    assert.deepEqual(
      collections.find((c) => c.id === folder).itemIds,
      folderIds,
    );
  }
  const mixed = await call("POST", "/favorites/batch", {
    itemIds: ["v_take", "s_missing", "s_tune", "old-id", "v_missing", "s_keep"],
    enabled: true,
  });
  assert.equal(mixed.status, 200);
  assert.deepEqual(mixed.body.itemIds, ["v_take", "s_tune", "s_keep"]);
  await writeFolder({ action: "create", collectionId: folder, name: "练习" });
  await writeFolder({
    action: "membership",
    collectionIds: [folder],
    mode: "add",
    itemIds: ["s_tune", "old-id", "v_missing", "v_take"],
  });
  await checkFavorites(["v_take", "s_tune", "s_keep"], ["s_tune", "v_take"]);

  assert.equal(
    (await save([{ type: "song.delete", id: "s_tune" }])).status,
    200,
  );
  await checkFavorites(["v_take", "s_keep"], ["v_take"]);
  await writeFolder({
    action: "reorder",
    collectionId: "default",
    baseItemIds: ["v_take", "s_tune", "s_keep"],
    itemIds: ["s_keep", "v_take"],
  });
  await checkFavorites(["s_keep", "v_take"], ["v_take"]);
  assert.equal(
    (await save([{ type: "video.delete", id: "v_take" }])).status,
    200,
  );
  await checkFavorites(["s_keep"], []);
});

test("资源偏好只对所属歌曲有效，换歌或摘下资源时清除原偏好", async () => {
  const { db, call, save } = await setup();
  try {
    await save([
      { type: "song.create", id: "s_p", data: { title: "P" } },
      { type: "song.create", id: "s_q", data: { title: "Q" } },
      {
        type: "video.create",
        id: "v_p",
        data: { bvid: "BV1pp411c7mD", cid: 1001, title: "P", songId: "s_p" },
      },
    ]);
    const wrong = await call("POST", "/resource-preferences", {
      songId: "s_q",
      videoId: "v_p",
    });
    assert.equal(wrong.status, 409);
    const right = await call("POST", "/resource-preferences", {
      songId: "s_p",
      videoId: "v_p",
    });
    assert.equal(right.status, 200);
    const preferences = async () =>
      (await call("GET", "/resource-preferences")).body;
    assert.deepEqual(await preferences(), { s_p: "v_p" });
    assert.equal(
      (
        await save([
          { type: "video.update", id: "v_p", data: { songId: "s_q" } },
        ])
      ).status,
      200,
    );
    assert.deepEqual(await preferences(), {});
    assert.equal(
      (
        await call("POST", "/resource-preferences", {
          songId: "s_q",
          videoId: "v_p",
        })
      ).status,
      200,
    );
    assert.deepEqual(await preferences(), { s_q: "v_p" });
    assert.equal(
      (
        await save([
          { type: "video.update", id: "v_p", data: { songId: null } },
        ])
      ).status,
      200,
    );
    assert.deepEqual(await preferences(), {});
  } finally {
    await db.end();
  }
});

test("history records the signed-in account, not an actor named in the request", async () => {
  const { db, call } = await setup();
  try {
    await call("POST", "/songs", {
      id: "s_who",
      title: "Who",
    });
    await call("PATCH", "/songs/s_who", { title: "Who?" });
    const forged = await call("POST", "/changes", {
      changes: [{ type: "song.update", id: "s_who", data: { note: "x" } }],
      actor: { id: "forged", username: "Mallory" },
    });
    assert.equal(forged.status, 200);
    const history = (await call("GET", "/audit?entity=song&id=s_who")).body;
    assert.ok(history.length === 3);
    for (const entry of history) assert.match(entry.actor, /^user:/);
    assert.ok(!history.some((entry) => entry.actor.includes("forged")));
  } finally {
    await db.end();
  }
});

test("preferences belong to the signed-in account and reject malformed input", async () => {
  const { db, call, save } = await setup();
  try {
    await save([
      { type: "song.create", id: "s_m", data: { title: "M" } },
      {
        type: "video.create",
        id: "v_m",
        data: { bvid: "BV1mm411c7mD", cid: 1001, title: "M", songId: "s_m" },
      },
    ]);
    assert.equal(
      (
        await call("POST", "/resource-preferences", {
          songId: "",
          videoId: "v_m",
        })
      ).status,
      400,
    );
    await call("POST", "/resource-preferences", {
      songId: "s_m",
      videoId: "v_m",
      userId: "someone-else",
    });
    const owners = await db.query(
      "SELECT p.username FROM user_resource_preferences r JOIN profiles p ON p.id=r.profile_id",
    );
    assert.deepEqual(
      owners.rows.map((row) => row.username),
      ["editor"],
    );
  } finally {
    await db.end();
  }
});

test("排除歌曲：上面还挂着资源时不行，同一批里先把资源移走就可以；已排除的歌不能再挂资源", async () => {
  const { db, library, save } = await setup();
  try {
    await save([
      {
        type: "song.create",
        id: "s_keep",
        data: { title: "春日影", artists: ["乐队"] },
      },
      {
        type: "song.create",
        id: "s_dup",
        data: { title: "春日影", artists: ["乐队 "] },
      },
      {
        type: "video.create",
        id: "v_dup",
        data: {
          bvid: "BV1aa411c7mA",
          cid: 1001,
          title: "春日影 KTV",
          songId: "s_dup",
        },
      },
    ]);
    const all = await library("?all=1");
    const blocked = await save([
      {
        type: "song.update",
        id: "s_dup",
        expected: songOf(all, "s_dup").updatedAt,
        data: { status: "excluded" },
      },
    ]);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "SONG_EXCLUDED");
    assert.equal(songOf(await library("?all=1"), "s_dup").status, "active");

    const moved = await save([
      {
        type: "song.update",
        id: "s_dup",
        expected: songOf(all, "s_dup").updatedAt,
        data: { status: "excluded" },
      },
      {
        type: "video.update",
        id: "v_dup",
        expected: videoOf(all, "v_dup").updatedAt,
        data: { songId: "s_keep" },
      },
    ]);
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const after = await library("?all=1");
    assert.equal(songOf(after, "s_dup").status, "excluded");
    assert.equal(videoOf(after, "v_dup").songId, "s_keep");
    assert.equal(songOf(await library(), "s_dup"), undefined, "前台看不到");

    const relink = await save([
      {
        type: "video.update",
        id: "v_dup",
        expected: videoOf(after, "v_dup").updatedAt,
        data: { songId: "s_dup" },
      },
    ]);
    assert.equal(relink.status, 409);

    const restored = await save([
      {
        type: "song.update",
        id: "s_dup",
        expected: songOf(after, "s_dup").updatedAt,
        data: { status: "active" },
      },
    ]);
    assert.equal(restored.status, 200);
    assert.equal(songOf(await library(), "s_dup").title, "春日影");
  } finally {
    await db.end();
  }
});

test("普通账号能把待入库的资源转为未审核，但不能撤销排除", async (t) => {
  const { db, call, library } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO videos(id,bvid,cid,title,status,source)
    VALUES('v_p','BV1pp411c7mP',1,'待入库','pending','manual'),
          ('v_r','BV1rr411c7mR',1,'已排除','rejected','manual')`);
  const move = (id) =>
    call("PATCH", "/videos/" + id, { status: "unreviewed" }, "member");
  const moved = await move("v_p");
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(videoOf(await library(), "v_p").status, "unreviewed");
  const restored = await move("v_r");
  assert.equal(restored.status, 403);
  assert.equal(restored.body.code, "CURATE_FORBIDDEN");
  assert.equal(videoOf(await library("?all=1"), "v_r").status, "rejected");
});

test("审核队列只带待入库、被报错及关联资料，未审核的不重复返回，归档另计数，两个读取都只接受有编辑权限的登录账号", async (t) => {
  const { db, api, call } = await setup();
  t.after(() => db.end());
  await db.query("INSERT INTO uploaders(mid,name) VALUES(101,'甲'),(102,'乙')");
  await db.query(
    "INSERT INTO songs(id,title,status) VALUES('s_a','甲','active'),('s_b','乙','active'),('s_old','归档','excluded')",
  );
  await db.query(`INSERT INTO videos(id,bvid,cid,title,status,song_id,uploader_mid,source)
    SELECT 'v_'||id,'BV'||id,1,id,state,song,mid,'manual' FROM (VALUES
      ('a','pending','s_a',101),('b','unreviewed',null,101),('c','reviewed','s_a',101),
      ('d','reviewed','s_b',102),('e','rejected','s_old',102),('f','unreviewed','s_b',102)
    ) AS v(id,state,song,mid)`);
  await db.query(`INSERT INTO reports(video_id,kind,note,reporter,resolved_at)
    VALUES('v_c','other','未处理','local',null),('v_b','dead_link','未处理','local',null),
          ('v_d','other','已处理','local',now())`);
  const queue = await call("GET", "/review/queue", undefined, "member");
  assert.equal(queue.status, 200, JSON.stringify(queue.body));
  const ids = (rows) => rows.map((r) => r.id).sort();
  // v_f 未审核且没有报错：在公开曲库里，不在队列里；v_b 未审核但被报错，仍在队列里
  assert.deepEqual(ids(queue.body.videos), ["v_a", "v_b", "v_c"]);
  assert.deepEqual(ids(queue.body.songs), ["s_a"]);
  assert.deepEqual(
    queue.body.uploaders.map((u) => u.mid),
    [101],
  );
  assert.deepEqual(queue.body.reports.map((r) => r.videoId).sort(), [
    "v_b",
    "v_c",
  ]);
  assert.deepEqual(queue.body.excludedCounts, { songs: 1, videos: 1 });
  const archived = (await call("GET", "/review/excluded?kind=video")).body;
  assert.deepEqual(ids(archived.videos), ["v_e"]);
  assert.deepEqual(ids(archived.songs), ["s_old"]);
  assert.deepEqual(
    archived.uploaders.map((u) => u.mid),
    [102],
  );
  assert.equal(archived.nextCursor, null);
  await db.query("DELETE FROM bilibili_bindings");
  const key = (
    await call("POST", "/keys", { name: "审核程序", scopes: ["review"] })
  ).body.token;
  for (const url of ["/review/queue", "/review/excluded?kind=song"]) {
    assert.equal((await call("GET", url, undefined, false)).status, 401);
    assert.equal((await call("GET", url, undefined, "member")).status, 403);
    const denied = await api.inject({
      method: "GET",
      url: "/api" + url,
      headers: { Authorization: "Bearer " + key },
    });
    assert.equal(denied.statusCode, 403);
  }
});

test("已排除按排除时间及 ID 翻页，恢复页尾或修改标题后游标仍可用", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO songs(id,title,status)
    SELECT 's_'||n, '歌曲 '||n,'excluded' FROM generate_series(1,4) n`);
  // 每页 2 条：第一页是 s_4、s_3
  const page = (after) => readExcluded(db, "song", "", after, 2);
  const first = await page();
  assert.deepEqual(
    first.songs.map((s) => s.id),
    ["s_4", "s_3"],
  );
  await call("PATCH", "/songs/s_3", { status: "active" });
  await call("PATCH", "/songs/s_1", { title: "100%_原名" });
  const next = await page(first.nextCursor);
  assert.deepEqual(
    next.songs.map((s) => s.id),
    ["s_2", "s_1"],
  );
  assert.equal(next.nextCursor, null);
  const search = (
    await call(
      "GET",
      "/review/excluded?kind=song&q=" + encodeURIComponent("%_"),
    )
  ).body;
  assert.deepEqual(
    search.songs.map((s) => s.id),
    ["s_1"],
  );
  assert.equal(
    (
      await call(
        "GET",
        "/review/excluded?kind=video&after=" +
          encodeURIComponent(first.nextCursor),
      )
    ).status,
    400,
  );
  const invalid = await call("GET", "/review/excluded?kind=song&after=bad");
  assert.equal(invalid.status, 400);
});
