// 曲库接口的行为检查：只看接口返回与读回来的数据，不看内部怎么查库。
// 数据库用内存 PostgreSQL（PGlite），执行的是线上同一份 schema.sql。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup() {
  const db = await openTestDatabase();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,'editor',false,'admin')",
    [profile],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("editor-token"), profile],
  );
  const member = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,must_change_password) VALUES($1,'member',false)",
    [member],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("member-token"), member],
  );
  const api = createTestApp(db);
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
  return { db, call, library, save };
}

const songOf = (doc, id) => doc.songs.find((song) => song.id === id);
const videoOf = (doc, id) => doc.videos.find((video) => video.id === id);

test("anyone can read the library; only signed-in editors can change it", async () => {
  const { db, call, library } = await setup();
  try {
    const empty = await library();
    assert.deepEqual(empty.songs, []);
    assert.ok(
      empty.tags.some((tag) => tag.id === "on"),
      "built-in tags exist",
    );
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

test("songs, videos and tags written through the API read back with their links", async () => {
  const { db, save, library } = await setup();
  try {
    const before = await library();
    const saved = await save([
      {
        type: "tag.create",
        id: "t_series",
        data: { name: "MyGO", scope: "song", kind: "series" },
      },
      {
        type: "song.create",
        id: "s_haruhikage",
        data: { title: "春日影", artist: "MyGO!!!!!", tagIds: ["t_series"] },
      },
      {
        type: "video.create",
        id: "v_one",
        data: {
          bvid: "BV1xx411c7mD",
          page: 2,
          title: "【KTV】春日影",
          songId: "s_haruhikage",
          tagIds: ["off"],
        },
      },
    ]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const doc = await library();
    assert.notEqual(doc.version, before.version);
    assert.deepEqual(
      { ...songOf(doc, "s_haruhikage"), updatedAt: undefined },
      {
        id: "s_haruhikage",
        title: "春日影",
        artist: "MyGO!!!!!",
        aliases: [],
        groupId: null,
        note: "",
        review: "reviewed",
        tagIds: ["t_series"],
        updatedAt: undefined,
      },
    );
    const video = videoOf(doc, "v_one");
    assert.equal(video.songId, "s_haruhikage");
    assert.equal(video.page, 2);
    assert.deepEqual(video.tagIds, ["off"]);
  } finally {
    await db.end();
  }
});

test("a batch either fully applies or leaves the library untouched", async () => {
  const { db, save, library } = await setup();
  try {
    const failed = await save([
      { type: "song.create", id: "s_kept_out", data: { title: "A" } },
      { type: "song.create", data: { title: "B", tagIds: ["no-such-tag"] } },
    ]);
    assert.equal(failed.status, 400);
    assert.equal(failed.body.code, "TAG_MISSING");
    assert.deepEqual((await library()).songs, []);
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
        data: { bvid: "BV1yy411c7mD", title: "B", songId: "s_b" },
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

test("the same video part cannot be collected twice", async () => {
  const { db, call } = await setup();
  try {
    const first = { bvid: "BV1zz411c7mD", page: 1, title: "X" };
    assert.equal((await call("POST", "/videos", first)).status, 201);
    const again = await call("POST", "/videos", first);
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "VIDEO_EXISTS");
  } finally {
    await db.end();
  }
});

test("any change can be reverted from its history, unless the record changed since", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "tag.create", id: "t_x", data: { name: "X", scope: "song" } },
      {
        type: "song.create",
        id: "s_c",
        data: { title: "Before", tagIds: ["t_x"] },
      },
    ]);
    await call("PATCH", "/songs/s_c", { title: "After", tagIds: [] });
    const history = (await call("GET", "/audit?entity=song&id=s_c")).body;
    assert.deepEqual(
      history.map((entry) => entry.action),
      ["update", "create"],
    );
    assert.equal(
      (await call("POST", `/audit/${history[0].id}/revert`, {})).status,
      200,
    );
    let song = songOf(await library(), "s_c");
    assert.equal(song.title, "Before");
    assert.deepEqual(song.tagIds, ["t_x"]);

    // 撤回之后又改过，再撤回较早的那次修改应当被拒绝
    await call("PATCH", "/songs/s_c", { note: "later" });
    const blocked = await call("POST", `/audit/${history[0].id}/revert`, {});
    assert.equal(blocked.status, 409);
    assert.equal(songOf(await library(), "s_c").note, "later");

    // 删除也能撤回，标签一并恢复
    await call("DELETE", "/songs/s_c", {});
    const deletion = (await call("GET", "/audit?entity=song&id=s_c")).body[0];
    assert.equal(deletion.action, "delete");
    await call("POST", `/audit/${deletion.id}/revert`, {});
    song = songOf(await library(), "s_c");
    assert.equal(song.title, "Before");
    assert.deepEqual(song.tagIds, ["t_x"]);
  } finally {
    await db.end();
  }
});

test("deleting a tag removes it everywhere, and reverting puts it back where it was", async () => {
  const { db, call, save, library } = await setup();
  try {
    await save([
      { type: "tag.create", id: "t_y", data: { name: "Y", scope: "song" } },
      { type: "song.create", id: "s_d", data: { title: "D", tagIds: ["t_y"] } },
    ]);
    await call("DELETE", "/tags/t_y", {});
    assert.deepEqual(songOf(await library(), "s_d").tagIds, []);
    const [entry] = (await call("GET", "/audit?entity=tag&id=t_y")).body;
    await call("POST", `/audit/${entry.id}/revert`, {});
    assert.deepEqual(songOf(await library(), "s_d").tagIds, ["t_y"]);
  } finally {
    await db.end();
  }
});

test("rejected records are hidden from the public library but visible to editors", async () => {
  const { db, call, library } = await setup();
  try {
    await call("POST", "/songs", { id: "s_r", title: "R", review: "rejected" });
    assert.equal(songOf(await library(), "s_r"), undefined);
    assert.equal(songOf(await library("?all=1"), "s_r").review, "rejected");
  } finally {
    await db.end();
  }
});

test("a preferred video must belong to the song it is chosen for", async () => {
  const { db, call, save } = await setup();
  try {
    await save([
      { type: "song.create", id: "s_p", data: { title: "P" } },
      { type: "song.create", id: "s_q", data: { title: "Q" } },
      {
        type: "video.create",
        id: "v_p",
        data: { bvid: "BV1pp411c7mD", title: "P", songId: "s_p" },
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
    assert.deepEqual((await call("GET", "/resource-preferences")).body, {
      s_p: "v_p",
    });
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
        data: { bvid: "BV1mm411c7mD", title: "M", songId: "s_m" },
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

test("普通账号新建与编辑直接生效（已审核），但不能审核或排除", async () => {
  const { db, call, library } = await setup();
  try {
    const created = await call(
      "POST",
      "/songs",
      { id: "s_m", title: "普通账号建的" },
      "member",
    );
    assert.equal(created.status, 201);
    assert.equal(songOf(await library("?all=1"), "s_m").review, "reviewed");
    assert.equal(
      (await call("PATCH", "/songs/s_m", { title: "改名" }, "member")).status,
      200,
    );
    const exclude = await call(
      "PATCH",
      "/songs/s_m",
      { review: "rejected" },
      "member",
    );
    assert.equal(exclude.status, 403);
    assert.equal(exclude.body.code, "REVIEW_FORBIDDEN");
    const excludedAtBirth = await call(
      "POST",
      "/songs",
      { title: "直接建成已排除", review: "rejected" },
      "member",
    );
    assert.equal(excludedAtBirth.status, 403);
    assert.equal(
      (await call("PATCH", "/songs/s_m", { review: "rejected" })).status,
      200,
      "管理员可以排除",
    );
    assert.equal(songOf(await library("?all=1"), "s_m").review, "rejected");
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
        data: { title: "春日影", artist: "乐队" },
      },
      {
        type: "song.create",
        id: "s_dup",
        data: { title: "春日影", artist: "乐队 " },
      },
      {
        type: "video.create",
        id: "v_dup",
        data: { bvid: "BV1aa411c7mA", title: "春日影 KTV", songId: "s_dup" },
      },
    ]);
    const all = await library("?all=1");
    const blocked = await save([
      {
        type: "song.update",
        id: "s_dup",
        expected: songOf(all, "s_dup").updatedAt,
        data: { review: "rejected" },
      },
    ]);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "SONG_EXCLUDED");
    assert.equal(songOf(await library("?all=1"), "s_dup").review, "reviewed");

    const moved = await save([
      {
        type: "song.update",
        id: "s_dup",
        expected: songOf(all, "s_dup").updatedAt,
        data: { review: "rejected" },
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
    assert.equal(songOf(after, "s_dup").review, "rejected");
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
        data: { review: "reviewed" },
      },
    ]);
    assert.equal(restored.status, 200);
    assert.equal(songOf(await library(), "s_dup").title, "春日影");
  } finally {
    await db.end();
  }
});
