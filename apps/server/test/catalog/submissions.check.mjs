// 收录与报错的行为检查：B 站读取用假数据，数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { matchSong } from "../../dist/modules/submissions/match.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";

const videos = {
  BV1aa411c7mA: {
    bvid: "BV1aa411c7mA",
    title: "【KTV字幕】春日影 - MyGO!!!!! Off Vocal",
    author: "字幕组甲",
    uploaderId: "101",
    videoWeight: 42.5,
    parts: [{ page: 1, cid: 1001, part: "", duration: 270 }],
  },
  BV1bb411c7mB: {
    bvid: "BV1bb411c7mB",
    title: "春日影 卡拉OK",
    author: "字幕组乙",
    uploaderId: "102",
    videoWeight: 3,
    parts: [{ page: 1, cid: 2001, part: "", duration: 260 }],
  },
  BV1cc411c7mC: {
    bvid: "BV1cc411c7mC",
    title: "MyGO!!!!! 歌回合集",
    author: "字幕组甲",
    uploaderId: "101",
    videoWeight: 10,
    parts: [
      { page: 1, cid: 3001, part: "春日影 MyGO!!!!! on vocal", duration: 270 },
      { page: 2, cid: 3002, part: "迷星叫 MyGO!!!!! LIVE", duration: 250 },
      { page: 3, cid: 3003, part: "碧天伴走 Off Vocal", duration: 240 },
    ],
  },
};
const readers = {
  async video(id) {
    if (!videos[id]) throw new Error("视频不存在或不可见");
    return videos[id];
  },
  async source({ page }) {
    return {
      page,
      items:
        page === 1
          ? [
              { bvid: "BV1aa411c7mA", title: "a" },
              { bvid: "BV1xx", unavailable: true },
            ]
          : [{ bvid: "BV1bb411c7mB", title: "b" }],
      finished: page === 2,
    };
  },
};

async function setup({ boundMember = true } = {}) {
  const db = await openTestDatabase();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,role) VALUES($1,'editor','admin')",
    [profile],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("t"), profile],
  );
  const member = randomUUID();
  await db.query("INSERT INTO profiles(id,username) VALUES($1,'member')", [
    member,
  ]);
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("member-token"), member],
  );
  if (boundMember) await bindTestAccount(db, "member");
  const api = createTestApp(db, { readers });
  const call = async (method, url, body, signedIn = true) => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(signedIn
          ? {
              Cookie:
                "__Host-atlas_session=" +
                (signedIn === "member" ? "member-token" : "t"),
            }
          : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  await call("POST", "/changes", {
    changes: [
      {
        type: "song.create",
        id: "s_haru",
        data: { title: "春日影", artists: ["MyGO!!!!!"] },
      },
      {
        type: "song.create",
        id: "s_haru_cover",
        data: { title: "春日影", artists: ["另一位歌手"] },
      },
      {
        type: "song.create",
        id: "s_mei",
        data: { title: "迷星叫", artists: ["MyGO!!!!!"] },
      },
      {
        type: "song.create",
        id: "s_heki",
        data: { title: "碧天伴走", artists: ["MyGO!!!!!"] },
      },
    ],
  });
  const library = async () => (await call("GET", "/library?all=1")).body;
  const video = async (bvid, page = 1) =>
    (await library()).videos.find((v) => v.bvid === bvid && v.page === page);
  return { db, call, library, video, memberId: member };
}

test("收录时存下视频所在的合集，各分 P 一样；只在全量曲库和审核队列里返回，公开曲库、增量不带，也不能改", async (t) => {
  const { db, call, video } = await setup();
  t.after(() => db.end());
  const season = {
    title: "邦多利ktv劲歌金曲",
    itemTitle: "イニシャル + ティアドロップス（十周年）",
  };
  videos.BV1svkRBKE9h = {
    bvid: "BV1svkRBKE9h",
    title: "【ai生成】印尼水产落泪十年目",
    author: "字幕组甲",
    uploaderId: "101",
    videoWeight: 1,
    season,
    parts: [
      { page: 1, cid: 9001, part: "on", duration: 200 },
      { page: 2, cid: 9002, part: "off", duration: 200 },
    ],
  };
  t.after(() => delete videos.BV1svkRBKE9h);
  const before = (await call("GET", "/library", undefined, false)).body;
  const added = await call("POST", "/submissions", {
    links: ["BV1svkRBKE9h", "BV1aa411c7mA"],
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.deepEqual((await video("BV1svkRBKE9h", 1)).season, season);
  assert.deepEqual((await video("BV1svkRBKE9h", 2)).season, season);
  assert.equal((await video("BV1aa411c7mA")).season, null, "不在合集里是 null");

  // 审核队列只有待入库和被报错的：把第 2 P 设成待入库再看
  await db.query(
    "UPDATE videos SET status='pending' WHERE bvid=$1 AND page=2",
    ["BV1svkRBKE9h"],
  );
  const queue = (await call("GET", "/review/queue")).body.videos;
  const queued = queue.filter((v) => v.bvid === "BV1svkRBKE9h");
  assert.ok(queued.some((v) => v.status === "pending"));
  for (const item of queued)
    assert.deepEqual(item.season, season, "审核队列带上合集");
  await db.query("UPDATE videos SET status='reviewed' WHERE bvid=$1", [
    "BV1svkRBKE9h",
  ]);

  const publicVideos = (await call("GET", "/library", undefined, false)).body
    .videos;
  assert.ok(publicVideos.length);
  assert.ok(
    publicVideos.every((v) => !("season" in v)),
    "公开曲库不带",
  );
  const delta = await call(
    "GET",
    "/library/delta?" +
      new URLSearchParams({ since: before.version, epoch: before.epoch }),
    undefined,
    false,
  );
  assert.equal(delta.body.mode, "delta");
  assert.ok(delta.body.upsertedVideos.length);
  assert.ok(
    delta.body.upsertedVideos.every((v) => !("season" in v)),
    "增量不带",
  );

  const id = (await video("BV1svkRBKE9h", 1)).id;
  const written = await call("POST", "/changes", {
    changes: [{ type: "video.update", id, data: { note: "看过" } }],
  });
  assert.equal(written.status, 200);
  assert.ok(!("season" in written.body.records[0]), "写入回执不带");
  for (const changes of [
    [{ type: "video.update", id, data: { season: null } }],
    [
      {
        type: "video.update",
        id,
        data: { season: { title: "改", itemTitle: "改" } },
      },
    ],
    [
      {
        type: "video.create",
        data: {
          bvid: "BV1zz411c7mZ",
          cid: 1,
          title: "t",
          season: { title: "a", itemTitle: "b" },
        },
      },
    ],
  ]) {
    const refused = await call("POST", "/changes", { changes });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  }
  assert.deepEqual((await video("BV1svkRBKE9h", 1)).season, season);
});

test("日向坂46 的团名不会单独命中《日向坂》", () => {
  const songs = ["日向坂", "アーカイブ"].map((title) => ({
    id: title,
    title,
    artists: ["日向坂46"],
    aliases: [],
  }));
  assert.equal(matchSong(songs, "【ニコカラ】日向坂46 未知曲"), null);
  assert.equal(
    matchSong(songs, "日向坂４６ - アーカイブ Off Vocal")?.title,
    "アーカイブ",
  );
  assert.equal(matchSong(songs, "日向坂 / 日向坂46")?.title, "日向坂");
});

test("自动挂歌只在曲名和演唱者都对上、且只对上一首时发生", () => {
  const songs = [
    {
      id: "a",
      title: "春日影",
      artists: ["MyGO!!!!!", "合唱歌手"],
      aliases: [],
    },
    { id: "b", title: "春日影", artists: ["另一位歌手"], aliases: [] },
    { id: "c", title: "MASK", artists: [], aliases: [] },
  ];
  assert.equal(matchSong(songs, "春日影 - MyGO!!!!! Off Vocal")?.id, "a");
  assert.equal(matchSong(songs, "春日影 另一位歌手 翻唱")?.id, "b");
  assert.equal(matchSong(songs, "春日影 合唱歌手")?.id, "a");
  const joint = [
    { id: "joint", title: "合唱曲", artists: ["乐队甲、乐队乙"], aliases: [] },
  ];
  assert.equal(matchSong(joint, "合唱曲 乐队乙"), null);
  assert.equal(matchSong(joint, "合唱曲 乐队甲、乐队乙")?.id, "joint");
  assert.equal(matchSong(songs, "春日影 卡拉OK"), null, "只有曲名");
  assert.equal(
    matchSong(songs, "MASK 某歌手"),
    null,
    "没填演唱者的歌不自动匹配",
  );
  assert.equal(
    matchSong(
      [
        ...songs,
        { id: "d", title: "春日影", artists: ["MyGO!!!!!"], aliases: [] },
      ],
      "春日影 MyGO!!!!!",
    ),
    null,
    "对上多首时不猜",
  );
});

test("手动添加后资源已审核且未挂歌，匹配结果只作为建议", async () => {
  const { db, call, video } = await setup();
  try {
    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: ["https://www.bilibili.com/video/BV1aa411c7mA/"],
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(
      result.body.results.map(
        ({ status, songId, suggestedSongId, candidates }) => [
          status,
          songId,
          suggestedSongId,
          candidates.map((s) => s.id),
        ],
      ),
      [["created", null, "s_haru", ["s_haru", "s_haru_cover"]]],
    );
    const saved = await video("BV1aa411c7mA");
    assert.equal(saved.songId, null);
    assert.equal(result.body.results[0].updatedAt, saved.updatedAt);
    assert.equal(result.body.results[0].multipart, false);
    assert.equal(saved.status, "reviewed");
    assert.equal(saved.vocal, "off");
    assert.equal(saved.uploaderMid, 101);
    assert.equal(saved.durationSec, 270);
    assert.equal(saved.priority, 42.5);
  } finally {
    await db.end();
  }
});

test("UP 主在收录时登记：读到新名字就更新，读到空名字不覆盖", async () => {
  const { db, call, library } = await setup();
  const source = videos.BV1cc411c7mC;
  const uploader = async (mid) =>
    (await library()).uploaders.find((item) => item.mid === mid)?.name;
  try {
    await call("POST", "/submissions", { links: ["BV1aa411c7mA"] });
    assert.equal(await uploader(101), "字幕组甲");
    videos.BV1cc411c7mC = { ...source, author: "字幕组甲新名" };
    await call("POST", "/submissions", { links: ["BV1cc411c7mC"] });
    assert.equal(await uploader(101), "字幕组甲新名", "UP 主改名后跟着更新");
    videos.BV1cc411c7mC = { ...source, author: "" };
    await call("POST", "/submissions", { links: ["BV1cc411c7mC"] });
    assert.equal(await uploader(101), "字幕组甲新名", "读到空名字不覆盖");
  } finally {
    videos.BV1cc411c7mC = source;
    await db.end();
  }
});

test("只有曲名对上的资源不挂歌，但照样收录，可以按标题搜到", async () => {
  const { db, call, video } = await setup();
  try {
    await call("POST", "/submissions", { links: ["BV1bb411c7mB"] });
    const saved = await video("BV1bb411c7mB");
    assert.equal(saved.songId, null);
    assert.equal(saved.title, "春日影 卡拉OK");
  } finally {
    await db.end();
  }
});

test("关键词只用于搜索：存得下、改得了，但不参与自动挂歌和同名候选", async () => {
  const { db, call, library, video } = await setup();
  try {
    // 关键词里写了别的歌的曲名和演唱者；如果参与匹配，第一条会因为对上两首而不挂歌
    await call("POST", "/changes", {
      changes: [
        {
          type: "song.create",
          id: "s_kw",
          data: {
            title: "栞",
            artists: ["クリープハイプ"],
            keywords: ["春日影", "MyGO!!!!!", "春日影"],
          },
        },
      ],
    });
    const song = (await library()).songs.find((item) => item.id === "s_kw");
    assert.deepEqual(song.keywords, ["春日影", "MyGO!!!!!"], "去重");
    const automatic = await call("POST", "/submissions", {
      reviewed: true,
      links: ["BV1aa411c7mA"],
    });
    assert.equal(automatic.body.results[0].suggestedSongId, "s_haru");
    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: ["BV1bb411c7mB"],
    });
    const [part] = result.body.results;
    assert.ok(!part.candidates.some((item) => item.id === "s_kw"));
    const saved = await video("BV1bb411c7mB");
    const patched = await call("PATCH", "/videos/" + saved.id, {
      keywords: ["LIVE", "和声版"],
      expected: saved.updatedAt,
    });
    assert.equal(patched.status, 200);
    assert.deepEqual((await video("BV1bb411c7mB")).keywords, [
      "LIVE",
      "和声版",
    ]);
  } finally {
    await db.end();
  }
});

test("多 P 视频按各分 P 的标题分别匹配；带 ?p= 只收那一 P", async () => {
  const { db, call, library } = await setup();
  try {
    const link = "https://www.bilibili.com/video/BV1cc411c7mC/?p=2";
    const specified = await call("POST", "/submissions", {
      reviewed: true,
      links: [link],
      songId: "s_haru_cover",
    });
    assert.deepEqual(
      specified.body.results.map((row) => [
        row.page,
        row.suggestedSongId,
        row.candidates[0].id,
      ]),
      [[2, "s_haru_cover", "s_haru_cover"]],
    );
    assert.deepEqual(
      (await library()).videos.map((row) => [row.page, row.songId]),
      [[2, null]],
    );

    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: ["BV1cc411c7mC"],
      songId: "s_mei",
    });
    const fresh = result.body.results.filter((row) => row.status === "created");
    assert.ok(fresh.every((row) => row.multipart));
    assert.deepEqual(
      fresh.map((row) => [
        row.page,
        row.suggestedSongId,
        row.candidates.map((s) => s.id),
      ]),
      [
        [1, "s_haru", ["s_mei", "s_haru", "s_haru_cover"]],
        [3, null, ["s_mei", "s_heki"]],
      ],
    );
    const before = (await library()).videos.sort((a, b) => a.page - b.page);
    assert.deepEqual(
      before.map((row) => [row.songId, row.vocal]),
      [
        [null, "on"],
        [null, "unknown"],
        [null, "off"],
      ],
    );
    // 用户改选第 1 P，给第 3 P 另选一首歌，第 2 P 保持未关联。
    const linked = await call(
      "POST",
      "/changes",
      {
        changes: fresh.map((row, index) => ({
          type: "video.update",
          id: row.id,
          expected: row.updatedAt,
          data: { songId: index === 0 ? "s_haru_cover" : "s_mei" },
        })),
      },
      "member",
    );
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.deepEqual(
      (await library()).videos
        .sort((a, b) => a.page - b.page)
        .map((row) => row.songId),
      ["s_haru_cover", null, "s_mei"],
    );
  } finally {
    await db.end();
  }
});

test("添加多 P 视频时版本名可从总标题找歌，候选结合两边的署名排序，保留原来的自动推荐", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  const bvid = "BV1dd411c7mD";
  videos[bvid] = {
    ...videos.BV1cc411c7mC,
    bvid,
    title: "【KTV】春日影 - 另一位歌手",
    parts: [
      { page: 1, cid: 4001, part: "off vocal", duration: 270 },
      { page: 2, cid: 4002, part: "迷星叫 - MyGO!!!!!", duration: 260 },
      { page: 3, cid: 4003, part: "春日影", duration: 270 },
    ],
  };
  t.after(() => {
    delete videos[bvid];
  });
  const { body } = await call("POST", "/submissions", {
    links: [bvid],
    reviewed: true,
  });
  assert.deepEqual(
    body.results.map((row) => [
      row.suggestedSongId,
      row.candidates.map((song) => song.id),
    ]),
    [
      [null, ["s_haru_cover", "s_haru"]],
      ["s_mei", ["s_mei", "s_haru", "s_haru_cover"]],
      [null, ["s_haru_cover", "s_haru"]],
    ],
  );
});

test("从歌曲找单 P 资源时目标歌曲排在首位，关闭后资源仍然未挂歌", async () => {
  const { db, call, video } = await setup();
  try {
    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: ["BV1bb411c7mB"],
      songId: "s_haru_cover",
    });
    const [part] = result.body.results;
    assert.equal(part.suggestedSongId, "s_haru_cover");
    assert.deepEqual(
      part.candidates.map((song) => song.id),
      ["s_haru_cover", "s_haru"],
    );
    const saved = await video("BV1bb411c7mB");
    assert.equal(saved.songId, null);
    assert.equal(saved.status, "reviewed");
  } finally {
    await db.end();
  }
});

test("一个视频读取失败不影响同一批里的其他视频", async () => {
  const { db, call } = await setup();
  try {
    const result = await call("POST", "/submissions", {
      links: ["BV1zz411c7mZ", "BV1aa411c7mA"],
    });
    assert.deepEqual(
      result.body.results.map((r) => r.status),
      ["failed", "created"],
    );
    assert.match(result.body.results[0].message, /不存在/);
  } finally {
    await db.end();
  }
});

test("合集链接按页展开成视频列表，跳过不可用的视频", async () => {
  const { db, call } = await setup();
  try {
    const link = "https://space.bilibili.com/101/lists/1?type=season";
    const first = await call("POST", "/submissions/expand", { link });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(
      first.body.items.map((i) => i.link),
      ["BV1aa411c7mA"],
    );
    assert.equal(first.body.finished, false);
    const second = await call("POST", "/submissions/expand", { link, page: 2 });
    assert.deepEqual(
      second.body.items.map((i) => i.link),
      ["BV1bb411c7mB"],
    );
    assert.equal(second.body.finished, true);
  } finally {
    await db.end();
  }
});

test("未登录不能收录", async () => {
  const { db, call, library } = await setup();
  try {
    const result = await call(
      "POST",
      "/submissions",
      { links: ["BV1aa411c7mA"] },
      false,
    );
    assert.equal(result.status, 401);
    assert.deepEqual((await library()).videos, []);
  } finally {
    await db.end();
  }
});

test("报错需要登录，未绑定的普通账号也能提交。报错保留审核状态，处理需要整理权限", async () => {
  const { db, call, video, memberId } = await setup({ boundMember: false });
  try {
    await call("POST", "/submissions", {
      links: ["BV1aa411c7mA"],
      reviewed: true,
    });
    await call("POST", "/submissions", { links: ["BV1bb411c7mB"] });
    const a = (await video("BV1aa411c7mA")).id;
    const b = (await video("BV1bb411c7mB")).id;
    const guest = await call(
      "POST",
      "/reports",
      { videoId: a, kind: "dead_link" },
      false,
    );
    assert.equal(guest.status, 401);
    for (const [videoId, kind] of [
      [a, "wrong_vocal"],
      [a, "dead_link"],
      [b, "wrong_song"],
    ])
      assert.equal(
        (await call("POST", "/reports", { videoId, kind }, "member")).status,
        200,
      );
    assert.equal((await video("BV1aa411c7mA")).status, "reviewed");
    assert.deepEqual(
      (await call("GET", "/reports")).body.map((r) => r.videoId).sort(),
      [a, a, b].sort(),
    );
    await bindTestAccount(db, "member");
    const byMember = await call(
      "POST",
      "/reports/resolve",
      { videoIds: [a] },
      "member",
    );
    assert.equal(byMember.status, 403);
    assert.equal(byMember.body.code, "CURATE_FORBIDDEN");
    const handled = await call("POST", "/reports/resolve", {
      videoIds: [a, b],
    });
    assert.deepEqual(handled.body, { closed: 3 });
    assert.deepEqual((await call("GET", "/reports")).body, []);
    assert.equal((await video("BV1aa411c7mA")).status, "reviewed");
    assert.equal((await video("BV1bb411c7mB")).status, "unreviewed");
    const closed = await db.query(
      "SELECT video_id FROM reports WHERE reporter=$1 AND resolved_at IS NOT NULL ORDER BY video_id",
      ["user:" + memberId],
    );
    assert.deepEqual(
      closed.rows.map((row) => row.video_id),
      [a, a, b].sort(),
    );
    assert.equal(
      (await call("GET", "/reports", undefined, false)).status,
      401,
      "报错列表只给编辑者看",
    );
  } finally {
    await db.end();
  }
});

test("普通账号传 reviewed: true 收录的也直接算已审核", async () => {
  const { db, call, video } = await setup();
  try {
    const result = await call(
      "POST",
      "/submissions",
      { links: ["BV1aa411c7mA"], reviewed: true },
      "member",
    );
    assert.equal(result.status, 200);
    assert.equal((await video("BV1aa411c7mA")).status, "reviewed");
  } finally {
    await db.end();
  }
});

test("机器收录按标题匹配，指定歌曲只覆盖单 P 或链接指定的分 P", async () => {
  const { db, call, library } = await setup();
  try {
    const automatic = await call(
      "POST",
      "/submissions",
      {
        links: ["BV1aa411c7mA"],
      },
      "member",
    );
    assert.equal(automatic.status, 200);
    const specified = await call(
      "POST",
      "/submissions",
      {
        links: [
          "BV1bb411c7mB",
          "https://www.bilibili.com/video/BV1cc411c7mC/?p=3",
          "BV1cc411c7mC",
        ],
        songId: "s_haru_cover",
        reviewed: false,
      },
      "member",
    );
    assert.equal(specified.status, 200);
    const saved = (await library()).videos;
    assert.deepEqual(
      saved.map((v) => [v.bvid, v.page, v.songId, v.status]).sort(),
      [
        ["BV1aa411c7mA", 1, "s_haru", "unreviewed"],
        ["BV1bb411c7mB", 1, "s_haru_cover", "unreviewed"],
        ["BV1cc411c7mC", 1, "s_haru", "pending"],
        ["BV1cc411c7mC", 2, "s_mei", "pending"],
        ["BV1cc411c7mC", 3, "s_haru_cover", "pending"],
      ],
    );
  } finally {
    await db.end();
  }
});

test("reviewed 只接受布尔值，无效请求不收录资源", async () => {
  const { db, call, library } = await setup();
  try {
    for (const reviewed of ["false", null, 1]) {
      const result = await call("POST", "/submissions", {
        links: ["BV1aa411c7mA"],
        reviewed,
      });
      assert.equal(result.status, 400);
    }
    assert.deepEqual((await library()).videos, []);
  } finally {
    await db.end();
  }
});

test("没挂上歌的资源列出曲库里的同名歌曲，供用户确认要不要挂", async () => {
  const { db, call } = await setup();
  try {
    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: ["BV1bb411c7mB"],
    });
    const [part] = result.body.results;
    assert.equal(part.suggestedSongId, null);
    assert.deepEqual(part.candidates.map((song) => song.id).sort(), [
      "s_haru",
      "s_haru_cover",
    ]);
  } finally {
    await db.end();
  }
});

test("重复收录和排除都保留原资源，关联页始终能看到分 P 和视频标题", async () => {
  const { db, call, video } = await setup();
  const bvid = "BV1cc411c7mC";
  const submit = async () => {
    const result = await call("POST", "/submissions", {
      reviewed: true,
      links: [`https://www.bilibili.com/video/${bvid}/?p=3`],
    });
    assert.equal(result.status, 200);
    return result.body.results[0];
  };
  try {
    const created = await submit();
    const existing = await submit();
    await call("PATCH", "/videos/" + created.id, { status: "rejected" });
    const rejected = await submit();

    assert.deepEqual(
      [created.status, existing.status, rejected.status],
      ["created", "exists", "rejected"],
    );
    for (const part of [created, existing, rejected]) {
      assert.equal(part.id, created.id);
      assert.equal(part.title, "碧天伴走 Off Vocal – MyGO!!!!! 歌回合集");
      assert.equal(part.multipart, true);
    }
    assert.equal((await video(bvid, 3)).status, "rejected");
  } finally {
    await db.end();
  }
});

test("人手动添加的不看卡拉 OK 关键词，直接显示；B 站视频标签存下来", async () => {
  const { db, call } = await setup();
  try {
    videos.BV1cc411c7mC.tags = ["MyGO!!!!!", "歌回"];
    await call("POST", "/submissions", {
      reviewed: true,
      links: ["https://www.bilibili.com/video/BV1cc411c7mC/?p=3"],
    });
    const shown = (await call("GET", "/library", undefined, null)).body.videos;
    assert.deepEqual(
      shown.map((v) => [v.bvid, v.page, v.status, v.sourceTags]),
      [["BV1cc411c7mC", 3, "reviewed", ["MyGO!!!!!", "歌回"]]],
    );
  } finally {
    delete videos.BV1cc411c7mC.tags;
    await db.end();
  }
});

test("待入库的资源被人手动添加同一链接时直接放进曲库，普通账号添加也一样", async () => {
  const { db, call } = await setup();
  try {
    await call("POST", "/submissions", {
      reviewed: true,
      links: ["https://www.bilibili.com/video/BV1bb411c7mB/"],
    });
    // 模拟订阅收录时判断不像卡拉 OK
    await db.query("UPDATE videos SET status='pending',song_id='s_haru'");
    const visible = async () =>
      (await call("GET", "/library", undefined, false)).body.videos.map(
        (v) => v.bvid,
      );
    assert.deepEqual(await visible(), []);

    const added = await call(
      "POST",
      "/submissions",
      {
        reviewed: true,
        links: ["https://www.bilibili.com/video/BV1bb411c7mB/"],
      },
      "member",
    );
    assert.deepEqual(
      added.body.results.map((r) => r.status),
      ["created"],
    );
    assert.deepEqual(await visible(), ["BV1bb411c7mB"]);
    const [video] = (await call("GET", "/library", undefined, false)).body
      .videos;
    assert.equal(video.status, "reviewed");
    assert.equal(video.songId, null);
    assert.deepEqual(
      added.body.results[0].candidates.map((song) => song.id).sort(),
      ["s_haru", "s_haru_cover"],
    );
  } finally {
    await db.end();
  }
});

test("同一视频插入新分 P 后，新资源单独收录，原分 P 仍用原来的站内 ID", async () => {
  const { db, call, library } = await setup();
  const source = videos.BV1cc411c7mC;
  const original = source.parts;
  const submit = async (page) => {
    const { body } = await call(
      "POST",
      "/submissions",
      {
        reviewed: true,
        links: [`https://www.bilibili.com/video/${source.bvid}/?p=${page}`],
      },
      "member",
    );
    return body.results[0];
  };
  try {
    const before = await submit(2);
    assert.equal(before.status, "created");

    source.parts = [
      original[0],
      { page: 2, cid: 3004, part: "新插入的歌", duration: 240 },
      ...original.slice(1).map((part) => ({ ...part, page: part.page + 1 })),
    ];
    const added = await submit(2);
    assert.equal(added.status, "created");
    assert.notEqual(added.id, before.id);

    const moved = await submit(3);
    assert.deepEqual([moved.status, moved.id], ["exists", before.id]);
    const saved = (await library()).videos;
    assert.deepEqual(
      Object.fromEntries(saved.map((v) => [v.cid, [v.id, v.page]])),
      {
        3002: [before.id, 3],
        3004: [added.id, 2],
      },
    );
  } finally {
    source.parts = original;
    await db.end();
  }
});
