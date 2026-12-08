// 企划导入的行为检查：导入程序（用 API Key）交目录 → 预览 → 导入；数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { requestDueCollections } from "../../dist/modules/importer/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup() {
  const db = await openTestDatabase();
  const id = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,'admin',false,'admin')",
    [id],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("admin-token"), id],
  );
  const api = createTestApp(db, { readers: {} });
  const call = async (method, url, body, token = "admin-token") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : null,
    };
  };
  const key = (
    await call("POST", "/keys", { name: "导入程序", scopes: ["import"] })
  ).body.token;
  const importer = (method, url, body) => call(method, url, body, key);
  const library = async () => (await call("GET", "/library?all=1")).body;
  return { db, call, importer, library };
}

const song = (n, extra = {}) => ({
  ref: "llfans:version:" + n,
  group: "llfans:song:" + Math.ceil(n / 2),
  title: "曲" + n,
  artist: "组合" + n,
  aliases: ["Song " + n],
  tags: [
    { name: "LoveLive!", kind: "series" },
    { name: "虹ヶ咲", kind: "series" },
  ],
  ...extra,
});
const catalog = (songs, extra = {}) => ({
  source: "lovelive",
  songs,
  ...extra,
});

test("交来目录后先预览；确认导入后新歌写成已审核，同曲组与标签都建好", async () => {
  const { db, call, importer, library } = await setup();
  try {
    const received = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(1), song(2), song(3)], {
        reviews: [{ kind: "song_type_conflict", ref: "llfans:version:3" }],
      }),
    );
    assert.equal(received.status, 200, JSON.stringify(received.body));
    assert.equal(received.body.status, "pending");
    assert.equal(received.body.newSongs, 3);
    assert.equal(received.body.reviews, 1);
    assert.deepEqual((await library()).songs, [], "确认前不写入");

    const preview = (await call("GET", "/import/catalogs/" + received.body.id))
      .body;
    assert.deepEqual(
      preview.songs.map((s) => s.ref),
      ["llfans:version:1", "llfans:version:2", "llfans:version:3"],
    );

    const applied = await call(
      "POST",
      "/import/catalogs/" + received.body.id + "/apply",
      {},
    );
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.deepEqual(applied.body.result, { created: 3, existing: 0 });
    const { songs, tags } = await library();
    assert.deepEqual(songs.map((s) => [s.title, s.status]).sort(), [
      ["曲1", "active"],
      ["曲2", "active"],
      ["曲3", "active"],
    ]);
    const group = (title) => songs.find((s) => s.title === title).groupId;
    assert.equal(group("曲1"), group("曲2"), "同一曲目的版本同组");
    assert.notEqual(group("曲2"), group("曲3"));
    const named = tags.filter((t) => ["LoveLive!", "虹ヶ咲"].includes(t.name));
    assert.equal(named.length, 2, "标签只建一次");
    assert.ok(songs.every((s) => s.tagIds.length === 2));
    assert.equal(
      (
        await call(
          "POST",
          "/import/catalogs/" + received.body.id + "/apply",
          {},
        )
      ).status,
      409,
      "同一份目录不能导入两次",
    );
  } finally {
    await db.end();
  }
});

test("导入过的歌以后不再碰：人工改名、排除都保留，下次只列出真正的新歌", async () => {
  const { db, call, importer, library } = await setup();
  try {
    const first = (
      await importer("POST", "/import/catalogs", catalog([song(1), song(2)]))
    ).body;
    await call("POST", "/import/catalogs/" + first.id + "/apply", {});
    let { songs } = await library();
    const byTitle = (title) => songs.find((s) => s.title === title).id;
    await call("PATCH", "/songs/" + byTitle("曲1"), {
      title: "人工改过的名字",
    });
    await call("PATCH", "/songs/" + byTitle("曲2"), { status: "excluded" });

    const second = (
      await importer(
        "POST",
        "/import/catalogs",
        catalog([song(1, { title: "来源改了名" }), song(2), song(4)]),
      )
    ).body;
    assert.equal(second.total, 3);
    assert.equal(second.newSongs, 1, "只有 4 是新的");
    await call("POST", "/import/catalogs/" + second.id + "/apply", {});
    songs = (await library()).songs;
    assert.deepEqual(songs.map((s) => [s.title, s.status]).sort(), [
      ["人工改过的名字", "active"],
      ["曲2", "excluded"],
      ["曲4", "active"],
    ]);
  } finally {
    await db.end();
  }
});

test("标签按名字或别名找，忽略全角半角与大小写；改过名的标签也能对上", async () => {
  const { db, call, importer, library } = await setup();
  try {
    await call("POST", "/changes", {
      changes: [
        {
          type: "tag.create",
          id: "t_nijigaku",
          data: {
            name: "虹咲",
            scope: "song",
            kind: "series",
            aliases: ["虹ヶ咲"],
          },
        },
        {
          type: "tag.create",
          id: "t_ll",
          data: { name: "ＬｏｖｅＬｉｖｅ！", scope: "song", kind: "series" },
        },
      ],
    });
    const received = (
      await importer("POST", "/import/catalogs", catalog([song(1)]))
    ).body;
    await call("POST", "/import/catalogs/" + received.id + "/apply", {});
    const { songs, tags } = await library();
    assert.deepEqual(songs[0].tagIds.sort(), ["t_ll", "t_nijigaku"]);
    assert.equal(tags.filter((t) => t.scope === "song").length, 2);
  } finally {
    await db.end();
  }
});

test("开了自动导入且采集没有失败时直接导入；有失败时等人确认", async () => {
  const { db, call, importer, library } = await setup();
  try {
    await call("PATCH", "/import/sources/lovelive", { autoImport: true });
    const failed = (
      await importer(
        "POST",
        "/import/catalogs",
        catalog([song(1)], { failures: [{ stage: "songs", reason: "503" }] }),
      )
    ).body;
    assert.equal(failed.status, "pending");
    const ok = (await importer("POST", "/import/catalogs", catalog([song(1)])))
      .body;
    assert.equal(ok.status, "imported");
    assert.equal((await library()).songs.length, 1);
    // 交目录是导入程序，登记新歌是本站：日志不记在导入程序的 Key 名下
    const actors = await db.query(
      "SELECT DISTINCT actor FROM audit_log WHERE entity='song'",
    );
    assert.deepEqual(
      actors.rows.map((r) => r.actor),
      ["system:import"],
    );
    const [source] = (await call("GET", "/import/sources")).body.filter(
      (s) => s.id === "lovelive",
    );
    assert.equal(source.latest.id, ok.id);
    assert.equal(
      (await call("POST", "/import/catalogs/" + failed.id + "/apply", {}))
        .status,
      409,
      "被新目录取代的旧预览不能再导入",
    );
  } finally {
    await db.end();
  }
});

test("目录里有不合法的歌整份不收，并指出第几首；放弃的预览不导入", async () => {
  const { db, call, importer } = await setup();
  try {
    const bad = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(1), song(2, { ref: "没有冒号" })]),
    );
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /第 2 首/);
    const received = (
      await importer("POST", "/import/catalogs", catalog([song(1)]))
    ).body;
    const discarded = await call(
      "POST",
      "/import/catalogs/" + received.id + "/discard",
      {},
    );
    assert.equal(discarded.body.status, "discarded");
    assert.equal(
      (await call("POST", "/import/catalogs/" + received.id + "/apply", {}))
        .status,
      409,
    );
  } finally {
    await db.end();
  }
});

test("启用的企划到期后自动建采集任务，导入程序能领到", async () => {
  const { db, call, importer } = await setup();
  try {
    assert.equal(await requestDueCollections(db), 0, "默认不启用");
    await call("PATCH", "/import/sources/bandori", {
      enabled: true,
      intervalHours: 24,
    });
    assert.equal(await requestDueCollections(db), 1);
    assert.equal(await requestDueCollections(db), 0, "刚建过，没到期");
    await importer("POST", "/workers/heartbeat", {
      capabilities: ["import:bandori"],
    });
    const job = await importer("POST", "/workers/jobs/claim", {});
    assert.equal(job.body.kind, "import:bandori");
    assert.equal(job.body.label, "采集 BanG Dream!");
    assert.deepEqual(job.body.params, { source: "bandori" });
  } finally {
    await db.end();
  }
});

test("导入程序可以查本站已有哪些外部编号（含已排除的），只交新歌时用它报的目录总数", async () => {
  const { db, call, importer, library } = await setup();
  try {
    const first = (
      await importer("POST", "/import/catalogs", catalog([song(1), song(2)]))
    ).body;
    await call("POST", "/import/catalogs/" + first.id + "/apply", {});
    const { songs } = await library();
    await call("PATCH", "/songs/" + songs[0].id, { status: "excluded" });
    const known = await importer(
      "GET",
      "/import/known?prefix=" + encodeURIComponent("llfans:version:"),
    );
    assert.deepEqual(known.body.refs, ["llfans:version:1", "llfans:version:2"]);
    assert.deepEqual(
      (
        await importer(
          "GET",
          "/import/known?prefix=" + encodeURIComponent("bestdori:"),
        )
      ).body.refs,
      [],
    );
    assert.equal(
      (
        await importer(
          "GET",
          "/import/known?prefix=" + encodeURIComponent("50%"),
        )
      ).status,
      400,
    );
    const second = (
      await importer(
        "POST",
        "/import/catalogs",
        catalog([song(3)], { total: 3 }),
      )
    ).body;
    assert.equal(second.total, 3);
    assert.equal(second.newSongs, 1);
  } finally {
    await db.end();
  }
});

test("API Key 只能调用导入程序接口：交目录、查已有编号可以，确认导入、改曲库、管理站点都被拒且不写入", async () => {
  const { db, importer, library } = await setup();
  try {
    const received = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(1)]),
    );
    assert.equal(received.status, 200);
    assert.equal(
      (await importer("GET", "/import/known?prefix=llfans:")).status,
      200,
    );

    const id = received.body.id;
    for (const [method, url, body] of [
      ["GET", "/import/catalogs/" + id],
      ["POST", "/import/catalogs/" + id + "/apply", {}],
      ["GET", "/import/sources"],
      ["PATCH", "/import/sources/lovelive", { autoImport: true }],
      [
        "POST",
        "/changes",
        {
          changes: [
            { type: "song.create", id: "s_key", data: { title: "Key 写的" } },
          ],
        },
      ],
      ["POST", "/submissions", { links: ["BV1xx411c7mD"] }],
      ["GET", "/library?all=1"],
      ["GET", "/subscriptions"],
      ["POST", "/keys", { name: "再来一个" }],
      ["GET", "/workers"],
      ["POST", "/workers/jobs", { kind: "import:lovelive" }],
    ]) {
      const response = await importer(method, url, body);
      assert.equal(response.status, 403, method + " " + url);
      // 曲库写入接口认 Key，按授予的权限拒绝；其他接口直接不收 Key
      assert.equal(
        response.body.code,
        url === "/changes" ? "KEY_FORBIDDEN" : "KEY_NOT_ALLOWED",
        method + " " + url,
      );
    }
    assert.deepEqual((await library()).songs, [], "没有写进任何歌");
  } finally {
    await db.end();
  }
});
