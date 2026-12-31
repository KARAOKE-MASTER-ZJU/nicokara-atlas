import test from "node:test";
import assert from "node:assert/strict";
import { createKtvClient } from "../../dist/modules/ktv/client.js";
import { createKaralive } from "../../dist/modules/ktv/karalive.js";
import { createKtvResourceVerifier as createVerifier } from "../../dist/modules/ktv/resource-verifier.js";
import { createBilibiliClient } from "@atlas/bilibili";
import { normalizeKtvTitle as normalize } from "@atlas/shared/rules/ktv-title";
import { withVisitor } from "../../../../tests/helpers/bilibili-visitor.mjs";

/** 资源校验用一个只连到假上游的 B 站客户端；fixture 自己处理访客请求时不再包一层。 */
const createKtvResourceVerifier = (fetcher, { visitor = true } = {}) =>
  createVerifier(
    createBilibiliClient({ fetcher: visitor ? withVisitor(fetcher) : fetcher })
      .videoDetails,
  );
test("risk-control responses never trigger invalid-resource fallback", async () => {
  for (const status of [412, 429, 503])
    await assert.rejects(
      createKtvResourceVerifier(async () =>
        Response.json({ code: -404 }, { status }),
      )("https://www.bilibili.com/video/BV1fpv6BaEHD/"),
      (error) => error.code === "KTV_RESOURCE_UNVERIFIED",
    );
});
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
const uuid = "d100892b-055b-469a-b370-10e14e514fde";
const input = () => ({
  roomId: "0d000721",
  uuid,
  song: {
    id: "ca9c69fd-7b7d-4fca-a917-242aa63f6740",
    title: "Song P3",
    addedBy: "自定义用户",
    url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=3&share_source=copy",
  },
});
test("video validity requires a successful Bilibili response and the requested P3", async () => {
  for (const [data, code] of [
    [{ code: -404 }, "KTV_RESOURCE_INVALID"],
    [{ code: -412 }, "KTV_RESOURCE_UNVERIFIED"],
    [
      { code: 0, data: { state: 0, pages: [{ page: 1, cid: 100 }] } },
      "KTV_RESOURCE_INVALID",
    ],
  ]) {
    const verify = createKtvResourceVerifier(async () => Response.json(data));
    await assert.rejects(
      verify(input().song.url),
      (error) => error.code === code,
    );
  }
  const verify = createKtvResourceVerifier(async (url) => {
    assert.equal(new URL(url).hostname, "api.bilibili.com");
    return Response.json({
      code: 0,
      data: { state: 0, pages: [{ page: 3, cid: 300 }] },
    });
  });
  await verify(input().song.url);
  await assert.rejects(
    createKtvResourceVerifier(async () => {
      throw Error("timeout");
    })(input().song.url),
    (error) => error.code === "KTV_RESOURCE_UNVERIFIED",
  );
});
function signedVerifierFixture({
  signedStatus = 200,
  signedCode = 0,
  pages = [{ page: 3, cid: 300 }],
} = {}) {
  const fetcher = async (raw, options) => {
    const url = new URL(raw);
    if (url.hostname === "www.bilibili.com")
      return new Response("", {
        headers: { "set-cookie": "buvid3=visitor; Path=/" },
      });
    if (url.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_4: "visitor-four" } });
    if (url.pathname === "/x/web-interface/nav")
      return Response.json({
        code: -101,
        data: {
          wbi_img: {
            img_url: "https://x/" + "a".repeat(32) + ".png",
            sub_url: "https://x/" + "b".repeat(32) + ".png",
          },
        },
      });
    assert.equal(url.pathname, "/x/web-interface/wbi/view");
    assert.match(url.searchParams.get("w_rid"), /^[0-9a-f]{32}$/);
    assert.match(options.headers.Cookie, /buvid3=visitor/);
    assert.match(options.headers.Cookie, /buvid4=visitor-four/);
    return signedStatus === 200
      ? Response.json({ code: signedCode, data: { state: 0, pages } })
      : new Response("Blocked", { status: signedStatus });
  };
  return { fetcher };
}
const verifyWith = (fixture) =>
  createKtvResourceVerifier(fixture.fetcher, { visitor: false });
test("signed details still reject genuine unavailable videos and missing parts", async () => {
  for (const signedCode of [-404, 62002, 62004, 62012]) {
    const fixture = signedVerifierFixture({ signedCode });
    await assert.rejects(
      verifyWith(fixture)(input().song.url),
      (error) => error.code === "KTV_RESOURCE_INVALID",
    );
  }
  const fixture = signedVerifierFixture({ pages: [{ page: 1, cid: 100 }] });
  await assert.rejects(
    verifyWith(fixture)(input().song.url),
    (error) => error.code === "KTV_RESOURCE_INVALID",
  );
});
test("platform title normalization removes bracketed karaoke labels and sharing suffixes", () => {
  assert.equal(
    normalize("【纯K投屏/自用】STAR BEAT!～ホシノコドウ～-Poppin'Party"),
    "STAR BEAT!～ホシノコドウ～-Poppin'Party",
  );
  assert.equal(normalize("【ニコカラ】Song (Off Vocal) - 哔哩哔哩"), "Song");
  assert.equal(normalize("【【ニコカラ】Song (Off Vocal)】"), "Song");
  assert.equal(normalize("Song (Acoustic Version)"), "Song (Acoustic Version)");
});

/**
 * 按 karalive 协议回应的假平台：addSongs 整批校验、按 id 去重；出错也是 HTTP 200 + success:false
 */
function fakeKaralive({ roomUuid = uuid, rejectTitle, lose = 0 } = {}) {
  const room = { uuid: roomUuid, queued: [], sung: [], singing: null };
  const calls = [];
  let lost = 0;
  const fetcher = async (url, options = {}) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://ktv.starfreedomx.top");
    calls.push(target.pathname);
    if (target.searchParams.get("roomId") !== "0d000721")
      return Response.json({ success: false, msg: "房间不存在" });
    if (target.pathname === "/api/songListInfo")
      return Response.json({ list: room });
    const { songs } = JSON.parse(options.body);
    const index = songs.findIndex((song) => song.title === rejectTitle);
    if (index !== -1)
      return Response.json({ success: false, index, msg: "歌曲名称不合法" });
    const known = new Set([...room.queued, ...room.sung].map((s) => s.id));
    const addedIds = [],
      skippedIds = [];
    for (const song of songs) {
      if (known.has(song.id)) skippedIds.push(song.id);
      else {
        room.queued.push(song);
        known.add(song.id);
        addedIds.push(song.id);
      }
    }
    // 模拟写进去了但响应丢了
    if (lost++ < lose) throw new Error("connection reset");
    return Response.json({ success: true, addedIds, skippedIds });
  };
  return { room, calls, platform: createKaralive(fetcher) };
}
const client = (karalive, verifyResource = async () => {}, options = {}) =>
  createKtvClient({ platform: karalive.platform, verifyResource, ...options });
const song = (n, title = "Song " + n) => ({
  id: "ca9c69fd-7b7d-4fca-a917-" + String(n).padStart(12, "0"),
  title,
  addedBy: "自定义用户",
  url:
    "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=" +
    n +
    "&share_source=copy",
});
const batch = (songs) => ({ roomId: "0d000721", uuid, songs });

test("单首点歌：规整链接与标题后加入房间，保留分 P", async () => {
  const karalive = fakeKaralive();
  assert.equal((await client(karalive).add(input())).success, true);
  assert.deepEqual(karalive.room.queued, [
    {
      id: input().song.id,
      title: "Song P3",
      addedBy: "自定义用户",
      url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=3",
    },
  ]);
});

test("单首点歌结果不明时，用同一个 id 重试不会重复加入", async () => {
  const karalive = fakeKaralive({ lose: 1 });
  await assert.rejects(
    client(karalive).add(input()),
    (error) => error.code === "KTV_UNCERTAIN",
  );
  assert.equal((await client(karalive).add(input())).success, true);
  assert.equal(karalive.room.queued.length, 1);
});

test("资源确定失效时不会加入房间；暂时查不清的要明确允许才加入", async () => {
  for (const code of ["KTV_RESOURCE_UNVERIFIED", "KTV_RESOURCE_INVALID"]) {
    const karalive = fakeKaralive();
    const ktv = client(karalive, async () => {
      throw Object.assign(Error("verification failed"), { code });
    });
    await assert.rejects(ktv.add(input()), (error) => error.code === code);
    const retried = ktv.add({ ...input(), allowUnverified: true });
    if (code === "KTV_RESOURCE_UNVERIFIED")
      assert.equal((await retried).success, true);
    else await assert.rejects(retried, (error) => error.code === code);
    assert.equal(
      karalive.room.queued.length,
      code === "KTV_RESOURCE_UNVERIFIED" ? 1 : 0,
    );
  }
});

test("连接时选择跳过资源检查后不再检查，但链接仍然校验", async () => {
  const karalive = fakeKaralive();
  let checks = 0;
  const ktv = client(karalive, async () => {
    checks++;
    throw Object.assign(Error("Cannot verify"), {
      code: "KTV_RESOURCE_UNVERIFIED",
    });
  });
  await assert.rejects(
    ktv.add({ ...input(), skipResourceCheck: "true" }),
    (error) => error.code === "KTV_RESOURCE_UNVERIFIED",
  );
  assert.equal(
    (await ktv.add({ ...input(), skipResourceCheck: true })).success,
    true,
  );
  assert.equal(checks, 1);
  await assert.rejects(
    ktv.add({
      ...input(),
      skipResourceCheck: true,
      song: { ...song(2), url: "https://evil.test/video/BV1GyKm6gE5M/" },
    }),
    /仅支持/,
  );
});

test("点歌用户名必填且有长度限制，不合法时不联系平台", async () => {
  const karalive = fakeKaralive();
  for (const addedBy of [undefined, "   ", "a".repeat(21), "bad\nname"])
    await assert.rejects(
      client(karalive).add({ ...input(), song: { ...input().song, addedBy } }),
      /点歌用户名/,
    );
  assert.deepEqual(karalive.calls, []);
});

test("房间号被复用成新房间时不点歌；房间不存在时提示重新连接", async () => {
  const karalive = fakeKaralive({
    roomUuid: "f100892b-055b-469a-b370-10e14e514fde",
  });
  await assert.rejects(
    client(karalive).add(input()),
    (error) => error.code === "KTV_ROOM_CHANGED",
  );
  await assert.rejects(
    client(karalive).addMany(batch([song(1)])),
    (error) => error.code === "KTV_ROOM_CHANGED",
  );
  await assert.rejects(
    client(fakeKaralive()).addMany({ ...batch([song(1)]), roomId: "gone" }),
    (error) => error.code === "KTV_ROOM_CHANGED",
  );
  assert.deepEqual(karalive.room.queued, []);
});

test("房间太久没有动静时一首都不加入，用户刚确认过的照常加入", async () => {
  const hoursAgo = (n) => Date.now() - n * 60 * 60 * 1000;
  const karalive = fakeKaralive();
  const ktv = client(karalive, undefined, { roomIdleHours: 1 });
  const add = (confirmedAt) => ktv.add({ ...input(), confirmedAt });
  const addMany = (confirmedAt) =>
    ktv.addMany({ ...batch([song(1), song(2)]), confirmedAt });
  const idle = (message) => ({ status: 409, code: "KTV_ROOM_IDLE", message });

  karalive.room.updatedAt = hoursAgo(47.5);
  await assert.rejects(add(), idle("房间 0d000721 已 47 小时没有动静"));
  karalive.room.updatedAt = hoursAgo(75);
  await assert.rejects(
    addMany(hoursAgo(2)),
    idle("房间 0d000721 已 3 天没有动静"),
  );
  assert.deepEqual(karalive.room.queued, []);

  await add(hoursAgo(0.5));
  await addMany(hoursAgo(0.5));
  assert.equal(karalive.room.queued.length, 3);
  // 上次其实已经加入的歌，重试时直接算成功
  assert.equal((await add()).success, true);

  karalive.room.updatedAt = hoursAgo(0.5);
  await ktv.addMany(batch([song(3)]));
  assert.equal(karalive.room.queued.length, 4);
});

test("批量点歌按顺序追加；同一批重试时已加入的跳过", async () => {
  const karalive = fakeKaralive();
  const songs = [1, 2, 3].map((n) => song(n));
  const first = await client(karalive).addMany(batch(songs));
  assert.deepEqual(
    first.addedIds,
    songs.map((s) => s.id),
  );
  const again = await client(karalive).addMany(batch([song(3), song(4)]));
  assert.deepEqual(again.skippedIds, [song(3).id]);
  assert.deepEqual(again.addedIds, [song(4).id]);
  assert.deepEqual(
    karalive.room.queued.map((s) => s.title),
    ["Song 1", "Song 2", "Song 3", "Song 4"],
  );
});

test("批量点歌里有一首不合法时整批不加入，并指出是第几首", async () => {
  // 本站先校验
  const karalive = fakeKaralive();
  await assert.rejects(
    client(karalive).addMany(batch([song(1), { ...song(2), addedBy: "" }])),
    (error) => error.status === 400 && error.index === 1,
  );
  // 平台再校验
  const strict = fakeKaralive({ rejectTitle: "Song 2" });
  await assert.rejects(
    client(strict).addMany(batch([song(1), song(2), song(3)])),
    (error) => error.code === "KTV_SONG_REJECTED" && error.index === 1,
  );
  assert.deepEqual(karalive.room.queued, []);
  assert.deepEqual(strict.room.queued, []);
});

test("批量点歌每次 1 到 20 首，同一批里不能有重复的歌", async () => {
  const karalive = fakeKaralive();
  for (const songs of [[], Array.from({ length: 21 }, (_, n) => song(n + 1))])
    await assert.rejects(client(karalive).addMany(batch(songs)), /1 到 20 首/);
  await assert.rejects(
    client(karalive).addMany(batch([song(1), song(1)])),
    (error) => error.index === 1,
  );
  assert.deepEqual(karalive.room.queued, []);
});

test("接口：读房间与点歌不写数据库，拦下跨站提交，批量出错时返回出错的那一首", async () => {
  const karalive = fakeKaralive({ rejectTitle: "Song 2" });
  const api = createTestApp(
    {
      query() {
        throw Error("Unexpected database query");
      },
    },
    { ktv: client(karalive) },
  );
  assert.equal(
    (
      await api.inject({
        url: "https://atlas.test/api/ktv/room?roomId=0d000721",
      })
    ).statusCode,
    200,
  );
  const send = (path, body, origin = "https://atlas.test") =>
    api.inject({
      url: "https://atlas.test/api/ktv/" + path,
      method: "POST",
      headers: {
        host: "atlas.test",
        "x-forwarded-proto": "https",
        "Content-Type": "application/json",
        Origin: origin,
      },
      payload: JSON.stringify(body),
    });
  assert.equal(
    (await send("song", input(), "https://evil.test")).statusCode,
    403,
  );
  assert.equal((await send("song", input())).statusCode, 200);
  const rejected = await send("songs", batch([song(1), song(2)]));
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.json().index, 1);
  const accepted = await send("songs", batch([song(1), song(3)]));
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().addedIds.length, 2);
  assert.equal(karalive.room.queued.length, 3);
});
