import test from "node:test";
import assert from "node:assert/strict";
import { createKtvClient as realKtvClient } from "../../dist/domains/ktv/client.js";
import { createKtvResourceVerifier } from "../../dist/domains/ktv/resource-verifier.js";
import { normalizeKtvTitle as normalize } from "@atlas/shared/rules/ktv-title";
test("risk-control responses never trigger invalid-resource fallback", async () => {
  for (const status of [412, 429, 503])
    await assert.rejects(
      createKtvResourceVerifier(async () =>
        Response.json({ code: -404 }, { status }),
      )("https://www.bilibili.com/video/BV1fpv6BaEHD/"),
      (error) => error.code === "KTV_RESOURCE_UNVERIFIED",
    );
});
const createKtvClient = (fetcher) => realKtvClient(fetcher, async () => {});
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
const uuid = "d100892b-055b-469a-b370-10e14e514fde";
const input = () => ({
  roomId: "0d000721",
  uuid,
  requestId: "d23c98fc-efca-4f63-8694-5f1e765b4322",
  song: {
    id: "ca9c69fd-7b7d-4fca-a917-242aa63f6740",
    title: "Song P3",
    addedBy: "自定义用户",
    url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=3&share_source=copy",
  },
});
const list = (queued = []) => ({ uuid, queued, sung: [], singing: null });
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
  primaryStatus = 412,
  primaryCode = -352,
  signedStatus = 200,
  signedCode = 0,
  pages = [{ page: 3, cid: 300 }],
} = {}) {
  const calls = [];
  const fetcher = async (raw, options) => {
    const url = new URL(raw);
    calls.push(url.pathname);
    if (url.pathname === "/x/web-interface/view")
      return primaryStatus === 200
        ? Response.json({ code: primaryCode })
        : new Response("HTML verification page", { status: primaryStatus });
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
  return { calls, fetcher };
}
test("KTV recovers from HTTP 412 and API risk-control codes through signed video details", async () => {
  for (const primaryStatus of [412, 200]) {
    const fixture = signedVerifierFixture({ primaryStatus });
    await createKtvResourceVerifier(fixture.fetcher)(input().song.url);
    await createKtvResourceVerifier(fixture.fetcher)(input().song.url);
    assert.equal(
      fixture.calls.filter((path) => path === "/x/web-interface/view").length,
      1,
    );
    assert.equal(
      fixture.calls.filter((path) => path === "/x/web-interface/nav").length,
      1,
    );
    assert.equal(
      fixture.calls.filter((path) => path === "/x/web-interface/wbi/view")
        .length,
      2,
    );
  }
});
test("signed fallback still rejects genuine unavailable videos and missing parts", async () => {
  for (const signedCode of [-404, 62002, 62004, 62012]) {
    const fixture = signedVerifierFixture({ signedCode });
    await assert.rejects(
      createKtvResourceVerifier(fixture.fetcher)(input().song.url),
      (error) => error.code === "KTV_RESOURCE_INVALID",
    );
  }
  const fixture = signedVerifierFixture({ pages: [{ page: 1, cid: 100 }] });
  await assert.rejects(
    createKtvResourceVerifier(fixture.fetcher)(input().song.url),
    (error) => error.code === "KTV_RESOURCE_INVALID",
  );
});
test("a rejected signed endpoint remains unverified and preserves diagnostic context", async () => {
  const fixture = signedVerifierFixture({ signedStatus: 412 });
  await assert.rejects(
    createKtvResourceVerifier(fixture.fetcher)(input().song.url),
    (error) =>
      error.code === "KTV_RESOURCE_UNVERIFIED" &&
      error.httpStatus === 412 &&
      error.stage === "签名视频详情",
  );
});
test("an invalid resource never reaches addSong", async () => {
  let writes = 0;
  const client = realKtvClient(
    async (url, options) => {
      if (options.method === "POST") writes++;
      return Response.json({ list: list() });
    },
    async () => {
      throw Object.assign(Error("invalid"), {
        code: "KTV_RESOURCE_INVALID",
        status: 409,
      });
    },
  );
  await assert.rejects(
    client.add(input()),
    (error) => error.code === "KTV_RESOURCE_INVALID",
  );
  assert.equal(writes, 0);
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
test("nickname is required and limited before contacting the platform", async () => {
  const client = createKtvClient(() => {
    throw Error("Must not contact platform");
  });
  for (const addedBy of [undefined, "   ", "a".repeat(21), "bad\nname"])
    await assert.rejects(
      client.add({ ...input(), song: { ...input().song, addedBy } }),
      /点歌用户名/,
    );
});
test("forwards only a fixed platform and preserves P3; checks room identity before writing", async () => {
  const calls = [];
  const client = createKtvClient(async (url, options) => {
    calls.push({ url, options });
    if (options.method !== "POST") return Response.json({ list: list() });
    const { song } = JSON.parse(options.body);
    assert.equal(song.addedBy, "自定义用户");
    assert.equal(song.url, "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=3");
    assert.equal(options.headers["request-id"], input().requestId);
    return Response.json({ success: true, song });
  });
  assert.equal((await client.add(input())).success, true);
  assert.equal(calls.length, 3);
  assert(
    calls.every((call) =>
      call.url.startsWith("https://ktv.starfreedomx.top/api/"),
    ),
  );
});
test("a replaced room prevents adding and rejects non-Bilibili URLs", async () => {
  let writes = 0;
  const client = createKtvClient(async (url, options) => {
    if (options.method === "POST") writes++;
    return Response.json({
      list: { ...list(), uuid: "f100892b-055b-469a-b370-10e14e514fde" },
    });
  });
  await assert.rejects(
    client.add(input()),
    (error) => error.code === "KTV_ROOM_CHANGED",
  );
  await assert.rejects(
    client.add({
      ...input(),
      song: { ...input().song, url: "https://evil.example/video/BV1GyKm6gE5M" },
    }),
    /仅支持/,
  );
  assert.equal(writes, 0);
});
for (const mode of ["timeout", "duplicate"])
  test(`${mode} reconciles the same song ID without another write`, async () => {
    let reads = 0,
      writes = 0;
    const client = createKtvClient(async (url, options) => {
      if (options.method === "POST") {
        writes++;
        if (mode === "timeout") throw new Error("lost response");
        return Response.json({ success: false, duplicated: true });
      }
      reads++;
      return Response.json({ list: list(reads > 1 ? [input().song] : []) });
    });
    assert.equal((await client.add(input())).success, true);
    assert.equal(writes, 1);
    assert.equal((await client.add(input())).success, true);
    assert.equal(writes, 1);
  });
test("unconfirmed add remains retryable and cannot be presented as success", async () => {
  const client = createKtvClient(async (url, options) =>
    options.method === "POST"
      ? Response.json({ duplicated: true })
      : Response.json({ list: list() }),
  );
  await assert.rejects(
    client.add(input()),
    (error) => error.code === "KTV_UNCERTAIN",
  );
});
test("API exposes room and add without database writes and blocks cross-site mutations", async () => {
  let writes = 0;
  const api = createTestApp(
    {
      query() {
        throw Error("Unexpected database query");
      },
    },
    {
      ktv: {
        readRoom: async () => ({ roomId: "0d000721", uuid, queuedCount: 0 }),
        add: async () => {
          writes++;
          return { success: true };
        },
      },
    },
  );
  assert.equal(
    (
      await api.inject({
        url: "https://atlas.test/api/ktv/room?roomId=0d000721",
      })
    ).statusCode,
    200,
  );
  const send = (origin) =>
    api.inject({
      url: "https://atlas.test/api/ktv/song",
      method: "POST",
      headers: {
        host: "atlas.test",
        "x-forwarded-proto": "https",
        "Content-Type": "application/json",
        Origin: origin,
      },
      payload: JSON.stringify(input()),
    });
  assert.equal((await send("https://evil.test")).statusCode, 403);
  assert.equal((await send("https://atlas.test")).statusCode, 200);
  assert.equal(writes, 1);
});
test("unverified resources require explicit opt-in; invalid resources remain blocked", async () => {
  for (const code of ["KTV_RESOURCE_UNVERIFIED", "KTV_RESOURCE_INVALID"]) {
    const client = realKtvClient(
      async (url, options) =>
        options.method === "POST"
          ? Response.json({
              success: true,
              song: JSON.parse(options.body).song,
            })
          : Response.json({ list: list() }),
      async () => {
        throw Object.assign(Error("verification failed"), { code });
      },
    );
    await assert.rejects(client.add(input()), (error) => error.code === code);
    if (code === "KTV_RESOURCE_UNVERIFIED")
      assert.equal(
        (await client.add({ ...input(), allowUnverified: true })).success,
        true,
      );
    else
      await assert.rejects(
        client.add({ ...input(), allowUnverified: true }),
        (error) => error.code === code,
      );
  }
});
test("connection opt-in skips verification entirely while room and URL checks remain enforced", async () => {
  let checks = 0,
    writes = 0;
  const client = realKtvClient(
    async (_url, options) => {
      if (options.method === "POST") {
        writes++;
        return Response.json({
          success: true,
          song: JSON.parse(options.body).song,
        });
      }
      return Response.json({ list: list() });
    },
    async () => {
      checks++;
      throw Object.assign(Error("Cannot verify"), {
        code: "KTV_RESOURCE_UNVERIFIED",
      });
    },
  );
  await assert.rejects(
    client.add({ ...input(), skipResourceCheck: "true" }),
    (error) => error.code === "KTV_RESOURCE_UNVERIFIED",
  );
  assert.equal(checks, 1);
  assert.equal(
    (await client.add({ ...input(), skipResourceCheck: true })).success,
    true,
  );
  assert.equal(checks, 1);
  assert.equal(writes, 1);
  await assert.rejects(
    client.add({
      ...input(),
      skipResourceCheck: true,
      song: { ...input().song, url: "https://evil.test/video/BV1GyKm6gE5M/" },
    }),
    /仅支持/,
  );
});
