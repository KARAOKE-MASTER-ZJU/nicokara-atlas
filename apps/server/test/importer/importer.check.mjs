// 企划导入的行为检查：导入程序（用 API Key）交目录 → 预览 → 导入；数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mergeSongs } from "../../../importer/src/sources/ikonoijoy.ts";
import { searchCandidateGate } from "@atlas/shared/rules/search-rules";
import { createKtvClient } from "../../dist/modules/ktv/client.js";
import { toCatalog } from "../../../importer/src/sources/lovelive.ts";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { runDueSubscription } from "../../dist/modules/subscriptions/service.js";
import { requestDueCollections } from "../../dist/modules/importer/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup(readers = {}) {
  const db = await openTestDatabase();
  const id = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,role) VALUES($1,'admin','admin')",
    [id],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("admin-token"), id],
  );
  const api = createTestApp(db, { readers });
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
  artists: ["组合" + n],
  aliases: ["Song " + n],
  categories: [["LoveLive!", "虹ヶ咲"]],
  ...extra,
});
const catalog = (songs, extra = {}) => ({
  source: "lovelive",
  songs,
  ...extra,
});

test("交来目录后先预览；确认导入后新歌写成已审核，同曲组与分类层级都建好", async () => {
  const { db, call, importer, library } = await setup();
  try {
    const received = await importer(
      "POST",
      "/import/catalogs",
      catalog(
        [
          song(1, { artists: [" 组合甲、乙 ", "成员丙", "成员丙", ""] }),
          song(2),
          song(3),
        ],
        {
          reviews: [{ ...song(4), note: "", kind: "unknown_category" }],
        },
      ),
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
    const { songs, categories } = await library();
    assert.deepEqual(songs.map((s) => [s.title, s.status]).sort(), [
      ["曲1", "active"],
      ["曲2", "active"],
      ["曲3", "active"],
    ]);
    assert.deepEqual(songs.find((s) => s.title === "曲1").artists, [
      "组合甲、乙",
      "成员丙",
    ]);
    const group = (title) => songs.find((s) => s.title === title).groupId;
    assert.equal(group("曲1"), group("曲2"), "同一曲目的版本同组");
    assert.notEqual(group("曲2"), group("曲3"));
    assert.equal(categories.length, 2, "分类只建一次");
    const top = categories.find((c) => c.name === "LoveLive!");
    const child = categories.find((c) => c.name === "虹ヶ咲");
    assert.equal(top.parentId, null);
    assert.equal(child.parentId, top.id, "下一层建在上一层下面");
    assert.ok(
      songs.every(
        (s) =>
          [...s.categoryIds].sort().join() === [top.id, child.id].sort().join(),
      ),
      "歌挂到路径上的每一层",
    );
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

test("分类按名字或别名找，忽略全角半角与大小写；已有分类的上级不改，缺的层建在上一层下面", async () => {
  const { db, call, importer, library } = await setup();
  try {
    await call("POST", "/changes", {
      changes: [
        {
          type: "category.create",
          id: "c_nijigaku",
          data: { name: "虹咲", aliases: ["虹ヶ咲"] },
        },
        {
          type: "category.create",
          id: "c_ll",
          data: { name: "ＬｏｖｅＬｉｖｅ！" },
        },
      ],
    });
    const received = (
      await importer(
        "POST",
        "/import/catalogs",
        catalog([
          song(1),
          song(3, {
            categories: [
              ["LoveLive!", "Liella!"],
              ["lovelive!", "Liella!"],
            ],
          }),
          song(4, { categories: [["虹ヶ咲", "ＬＩＥＬＬＡ！"]] }),
        ]),
      )
    ).body;
    const applied = await call(
      "POST",
      "/import/catalogs/" + received.id + "/apply",
      {},
    );
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    const { songs, categories } = await library();
    const of = (title) => songs.find((s) => s.title === title).categoryIds;
    assert.deepEqual([...of("曲1")].sort(), ["c_ll", "c_nijigaku"]);
    assert.equal(
      categories.find((c) => c.id === "c_nijigaku").parentId,
      null,
      "已有分类的上级不改",
    );
    const liella = categories.filter((c) => c.name === "Liella!");
    assert.equal(liella.length, 1, "同一路径只建一次");
    assert.equal(liella[0].parentId, "c_ll");
    assert.deepEqual([...of("曲3")].sort(), ["c_ll", liella[0].id].sort());
    assert.deepEqual(
      [...of("曲4")].sort(),
      ["c_nijigaku", liella[0].id].sort(),
    );
    assert.equal(categories.length, 3);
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

test("目录里的演唱者收到就按名字补建，已有的不动；没有新歌、没开自动导入也会建", async () => {
  const { db, call, importer, library } = await setup();
  try {
    const first = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(1)], {
        artists: [
          { name: "唐 可可", aliases: ["Liyuu"] },
          { name: "嵐 千砂都", aliases: ["岬なこ"] },
          // 同一份里重名（忽略空白）的只建第一行
          { name: "唐可可", aliases: ["别的写法"] },
        ],
      }),
    );
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const names = async () =>
      Object.fromEntries(
        (await library()).artists.map((a) => [a.name, a.aliases]),
      );
    assert.deepEqual(await names(), {
      "唐 可可": ["Liyuu"],
      "嵐 千砂都": ["岬なこ"],
    });
    assert.equal(
      (await library()).songs.length,
      0,
      "新歌照旧等确认，演唱者不等",
    );
    // 人手改过的别名不会被下一次采集覆盖
    const keke = (await library()).artists.find((a) => a.name === "唐 可可");
    await call("POST", "/changes", {
      changes: [
        {
          type: "artist.update",
          id: keke.id,
          data: { aliases: ["Liyuu", "手加"] },
        },
      ],
    });
    await call("POST", "/import/catalogs/" + first.body.id + "/apply", {});
    const again = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(1)], {
        artists: [
          { name: "唐可可", aliases: ["被覆盖了"] },
          { name: "平安名すみれ", aliases: ["ペイトン尚未"] },
        ],
      }),
    );
    assert.equal(again.status, 200);
    assert.equal(again.body.status, "completed", "没有新歌");
    assert.deepEqual(await names(), {
      "唐 可可": ["Liyuu", "手加"],
      "嵐 千砂都": ["岬なこ"],
      平安名すみれ: ["ペイトン尚未"],
    });
    const bad = await importer(
      "POST",
      "/import/catalogs",
      catalog([song(2)], {
        artists: [{ name: "好的" }, { aliases: ["没名字"] }],
      }),
    );
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /第 2 个演唱者/);
    assert.equal(
      Object.keys(await names()).includes("好的"),
      false,
      "不合法的目录整份不收",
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
      ["PUT", "/import/sources/lovelive/ignored", { ref: "llfans:song:1" }],
      ["DELETE", "/import/sources/lovelive/ignored", { ref: "llfans:song:1" }],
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
      // 曲库写入、收录和读取全量曲库按 Key 的权限判断。
      assert.equal(
        response.body.code,
        ["/changes", "/submissions", "/library?all=1"].includes(url)
          ? "KEY_FORBIDDEN"
          : "KEY_NOT_ALLOWED",
        method + " " + url,
      );
    }
    assert.deepEqual((await library()).songs, [], "没有写进任何歌");
  } finally {
    await db.end();
  }
});

test("LoveLive! 合唱可用一位成员挂歌，组合名和同歌的不同原唱仍能区分", async () => {
  // LL-Fans 曲目 57、41、356 的原唱版本。
  const version = (id, variant, displayName) => ({
    id,
    isOriginal: true,
    artistVariant: { id: variant, displayName },
  });
  const directory = toCatalog([
    {
      id: "57",
      name: "硝子の花園",
      series: [],
      songVersions: [version("297", "27", "絢瀬絵里、東條 希")],
    },
    {
      id: "41",
      name: "START:DASH!!",
      series: [],
      songVersions: [
        version("240", "19", "高坂穂乃果、南ことり、園田海未"),
        version("276", "1", "μ's"),
      ],
    },
    {
      id: "356",
      name: "Memories",
      series: [],
      songVersions: [
        version("1490", "97", "澁谷かのん"),
        version("1517", "99", "嵐 千砂都"),
      ],
    },
  ]);
  const recordings = new Map([
    ["BV1aa411c7mA", ["硝子の花園 東條 希", ["絢瀬絵里", "東條 希"]]],
    [
      "BV1bb411c7mB",
      ["START:DASH!! 南ことり", ["高坂穂乃果", "南ことり", "園田海未"]],
    ],
    ["BV1cc411c7mC", ["START:DASH!! μ's", ["μ's"]]],
    ["BV1dd411c7mD", ["Memories 嵐 千砂都", ["嵐 千砂都"]]],
    ["BV1ee411c7mE", ["Memories 澁谷かのん", ["澁谷かのん"]]],
    ["BV1ff411c7mF", ["Memories 澁谷かのん 嵐 千砂都", null]],
  ]);
  const readers = {
    async source() {
      return {
        finished: true,
        items: [...recordings].map(([bvid, [title]]) => ({ bvid, title })),
      };
    },
    async video(bvid) {
      const [title] = recordings.get(bvid);
      return {
        bvid,
        title,
        tags: ["ニコカラ"],
        parts: [{ page: 1, cid: 1001, part: "", duration: 180 }],
      };
    },
  };
  const { db, importer, call, library } = await setup(readers);
  try {
    const received = await importer("POST", "/import/catalogs", directory);
    assert.equal(received.status, 200, JSON.stringify(received.body));
    const applied = await call(
      "POST",
      "/import/catalogs/" + received.body.id + "/apply",
      {},
    );
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    const sub = await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    assert.equal(sub.status, 201, JSON.stringify(sub.body));
    await runDueSubscription(db, readers);
    const doc = await library();
    for (const [bvid, [title, artists]] of recordings) {
      const resource = doc.videos.find((video) => video.bvid === bvid);
      assert.ok(resource, title);
      assert.equal(resource.status, "unreviewed", title);
      if (artists === null) {
        assert.equal(resource.songId, null, title);
      } else {
        const song = doc.songs.find((s) => s.id === resource.songId);
        assert.deepEqual(song?.artists, artists, title);
        assert.ok(title.startsWith(song.title), title);
      }
    }
  } finally {
    await db.end();
  }
});

test("零首新歌自动完成，预览分开显示自动处理、人工核对和失败；没有分区的核对项不列出但留在目录记录里", async (t) => {
  const { db, call, importer } = await setup();
  t.after(() => db.end());
  const draft = {
    ...song(1),
    ref: "moenotes:music:1",
    group: null,
    note: "https://example.org/song/1",
  };
  const received = await importer("POST", "/import/catalogs", {
    source: "bandori",
    songs: [],
    reviews: [
      {
        ...draft,
        kind: "ambiguous_match",
        matches: ["bestdori:music:1", "bestdori:music:2"],
      },
      { ...draft, ref: "bestdori:music:2", kind: "duplicate_entry" },
      { kind: "legacy_reason", title: "旧条目" },
      {
        kind: "type_conflict",
        ref: "bestdori:music:1",
        title: "旧目录的已处理项",
      },
    ],
    failures: [{ stage: "song", reason: "HTTP 503" }],
  });
  assert.equal(received.status, 200, JSON.stringify(received.body));
  assert.equal(received.body.status, "completed");
  assert.equal(received.body.newSongs, 0);
  assert.equal(received.body.reviews, 1);
  assert.ok(received.body.decidedAt);
  const url = "/import/catalogs/" + received.body.id;
  const { body, status } = await call("GET", url);
  assert.equal(status, 200, JSON.stringify(body));
  const manual = body.reviews.find((item) => item.ref === draft.ref);
  assert.equal(manual.actionable, true);
  assert.deepEqual(manual.matches, ["bestdori:music:1", "bestdori:music:2"]);
  assert.equal(manual.note, draft.note);
  assert.deepEqual(
    body.reviews.map((item) => item.ref),
    [draft.ref],
  );
  assert.deepEqual(body.automatic.map((item) => item.kind).sort(), [
    "duplicate_entry",
    "type_conflict",
  ]);
  // 没认出来的旧原因不属于任何分区：不列进可操作列表，但也留在目录记录里，不会被当成已处理丢掉
  const stored = (
    await db.query("SELECT reviews FROM import_catalogs WHERE id=$1::bigint", [
      received.body.id,
    ])
  ).rows[0].reviews;
  assert.ok(
    stored.some(
      (item) => item.kind === "legacy_reason" && item.title === "旧条目",
    ),
    "未识别的旧原因留在目录记录里",
  );
  assert.equal(body.failures[0].reason, "HTTP 503");
  assert.equal((await call("POST", url + "/apply", {})).status, 409);
  assert.equal((await call("POST", url + "/discard", {})).status, 409);

  const pending = (
    await importer("POST", "/import/catalogs", {
      source: "bandori",
      songs: [draft, draft],
    })
  ).body;
  assert.equal(pending.reviews, 0);
  const pendingUrl = "/import/catalogs/" + pending.id;
  await call("POST", pendingUrl + "/discard", {});
  const discarded = (await call("GET", pendingUrl)).body;
  assert.equal(discarded.status, "discarded");
  assert.equal(discarded.songs.length, 1);
  assert.deepEqual(
    discarded.automatic.map((item) => [item.kind, item.ref, item.note]),
    [["duplicate_ref", draft.ref, draft.note]],
  );
});

test("忽略与恢复按企划和编号生效，手工收录后从人工核对和新歌中消失", async (t) => {
  const { db, call, importer } = await setup();
  t.after(() => db.end());
  const ref = "bestdori:music:273",
    draft = {
      ...song(1),
      ref,
      title: "[原曲] final phase",
      note: "https://example.org/273",
      kind: "missing_artist",
      artists: [],
    };
  const submit = async (source, reviews = [draft], songs = []) => {
    const res = await importer("POST", "/import/catalogs", {
      source,
      songs,
      reviews,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return "/import/catalogs/" + res.body.id;
  };
  await submit("bandori");
  const other = await submit("lovelive");
  const action = "/import/sources/bandori/ignored";
  const count = async () =>
    (await call("GET", "/import/sources")).body.find((s) => s.id === "bandori")
      .latest.reviews;
  assert.equal(
    (await call("PUT", action, { ref: "bestdori:music:99" })).status,
    404,
  );
  assert.equal((await call("PUT", action, { ref })).status, 204);
  assert.equal((await call("PUT", action, { ref })).status, 204);
  assert.equal(await count(), 0);
  assert.equal((await call("GET", other)).body.reviews.length, 1);
  let url = await submit("bandori", []);
  assert.deepEqual(
    (await call("GET", url)).body.ignored.map((r) => [r.ref, r.title]),
    [[ref, draft.title]],
  );
  url = await submit("bandori", [{ ...draft, title: "新标题" }]);
  assert.equal((await call("GET", url)).body.reviews.length, 0);
  assert.equal((await call("DELETE", action, { ref })).status, 204);
  const restored = (await call("GET", url)).body;
  assert.equal(restored.ignored.length, 0);
  assert.deepEqual(
    restored.reviews.map((r) => [r.ref, r.title]),
    [[ref, "新标题"]],
  );
  assert.equal(await count(), 1);
  const created = await call("POST", "/changes", {
    changes: [
      {
        type: "song.create",
        data: {
          title: draft.title,
          artists: ["补上的演唱者"],
          externalRef: ref,
        },
      },
    ],
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal((await call("GET", url)).body.reviews.length, 0);
  assert.equal(await count(), 0);
  assert.ok(
    (
      await importer("GET", "/import/known?prefix=bestdori:music:")
    ).body.refs.includes(ref),
  );
  url = await submit("bandori", [draft], [draft]);
  const again = (await call("GET", url)).body;
  assert.equal(again.status, "completed");
  assert.equal(again.songs.length, 0);
  assert.equal(again.reviews.length, 0);
});

test("信息不全从当前曲库读取：入库前没有跳转，增量采集后仍可补全，补好立即移出", async (t) => {
  const { db, call, importer } = await setup();
  t.after(() => db.end());
  const draft = {
    ...song(1),
    ref: "fujiwarahaji:music:14165",
    title: "総選挙曲",
    artists: [],
    categories: [["偶像大师", "765AS"]],
    note: "https://example.org/14165",
  };
  const received = await importer("POST", "/import/catalogs", {
    source: "imas",
    songs: [draft],
    reviews: [{ ...draft, kind: "imported_without_artist" }],
  });
  assert.equal(received.status, 200, JSON.stringify(received.body));
  const url = "/import/catalogs/" + received.body.id;
  const pending = (await call("GET", url)).body;
  assert.equal(received.body.reviews, 0);
  assert.deepEqual(
    pending.incomplete.map((r) => [r.ref, r.songId]),
    [[draft.ref, null]],
  );
  assert.equal((await call("POST", url + "/apply", {})).status, 200);
  const applied = (await call("GET", url)).body;
  const id = applied.incomplete[0].songId;
  assert.ok(id);
  const latest = (
    await importer("POST", "/import/catalogs", {
      source: "imas",
      songs: [],
      reviews: [],
    })
  ).body;
  const latestUrl = "/import/catalogs/" + latest.id;
  const current = (await call("GET", latestUrl)).body;
  assert.deepEqual(
    current.incomplete.map((r) => [r.title, r.songId]),
    [[draft.title, id]],
  );
  assert.deepEqual(current.reviews, []);
  assert.equal(
    (await call("PATCH", "/songs/" + id, { artists: ["补上的演唱者"] })).status,
    200,
  );
  assert.deepEqual((await call("GET", latestUrl)).body.incomplete, []);
});

test("符号系导入后，B 站订阅只挂署名明确的歌曲，KTV 保留伴奏分 P", async (t) => {
  const title = "君の青に成る";
  const bvid = "BV1aa411c7mA";
  const parts = [
    "【ニコカラ】君の青に成る Come On",
    "【ニコカラ】≠ME 君の青に成る Off Vocal",
    "【ニコカラ】≠ME 未知曲",
    "【ニコカラ】≠ME - ≠ME",
    "【ニコカラ】＝LOVE - 夢の続き",
    "【ニコカラ】≒JOY - ロックスター様",
  ];
  assert.equal(searchCandidateGate(parts[1], "", title), "title");
  assert.equal(searchCandidateGate("≠ME " + title + " MV", "", title), null);
  const readers = {
    async source() {
      return { finished: true, items: [{ bvid, title: "ニコカラ 合集" }] };
    },
    async video() {
      return {
        bvid,
        title: "ニコカラ 合集",
        tags: ["ニコカラ"],
        parts: parts.map((part, i) => ({
          page: i + 1,
          cid: 100 + i,
          part,
          duration: 180,
        })),
      };
    },
  };
  const { db, call, importer, library } = await setup(readers);
  t.after(() => db.end());
  const songs = mergeSongs(
    [
      ["≠ME", title],
      ["≠ME", "≠ME"],
      ["=LOVE", "=LOVE"],
      ["=LOVE", "夢の続き"],
      ["≒JOY", "≒JOY"],
      ["≒JOY", "ロックスター様"],
    ].map(([artist, title]) => ({ artists: [artist], title, url: "" })),
  );
  const submit = () =>
    importer("POST", "/import/catalogs", { source: "ikonoijoy", songs });
  const received = await submit();
  assert.equal(received.body.status, "pending", JSON.stringify(received.body));
  assert.equal(
    (await call("POST", "/import/catalogs/" + received.body.id + "/apply", {}))
      .body.result.created,
    6,
  );
  assert.equal((await submit()).body.newSongs, 0);
  await call("POST", "/subscriptions", {
    link: "https://space.bilibili.com/101",
  });
  await runDueSubscription(db, readers);
  const doc = await library();
  const videos = doc.videos.sort((a, b) => a.page - b.page);
  assert.deepEqual(
    videos.map((v) => doc.songs.find((s) => s.id === v.songId)?.title),
    [undefined, title, undefined, "≠ME", "夢の続き", "ロックスター様"],
  );
  const off = videos[1];
  assert.equal(off.status, "unreviewed");
  assert.equal(off.vocal, "off");
  const uuid = randomUUID();
  const queued = [];
  const client = createKtvClient({
    platform: {
      readRoom: async () => ({ uuid, queued, sung: [], singing: null }),
      addSongs: async (_, items) => queued.push(...items),
    },
    verifyResource: async (url) =>
      assert.equal(url, "https://www.bilibili.com/video/" + bvid + "/?p=2"),
  });
  await client.add({
    roomId: "test",
    uuid,
    song: {
      id: randomUUID(),
      addedBy: "测试",
      title: off.partTitle,
      url: `https://www.bilibili.com/video/${off.bvid}/?p=${off.page}`,
    },
  });
  assert.ok(queued[0].title.includes(title));
  assert.ok(queued[0].url.endsWith("?p=2"));
});
