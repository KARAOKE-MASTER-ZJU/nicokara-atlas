import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectVideo,
  checkIdentity,
  applyResourceInspection,
} from "../../dist/domains/resources/inspection.js";
import { unavailableTag } from "../../dist/domains/resources/resource-status.js";
import {
  finishResourceCheck,
  createResourceCheck,
} from "../../dist/domains/resources/check-service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
const url = "https://www.bilibili.com/video/BV1fpv6BaEHD/";
const data = () => ({
  tags: [{ id: "off", name: "Off Vocal", scope: "video" }],
  tracks: [],
  versions: [],
  videos: [
    { id: "a", url, tagIds: ["off"], priority: 99 },
    { id: "b", url: url + "?p=2", tagIds: [], priority: 42 },
  ],
});
const item = {
  key: "BV1fpv6BaEHD",
  resources: [
    { videoId: "a", url, page: 1 },
    { videoId: "b", url: url + "?p=2", page: 2 },
  ],
};
const upstream = {
  code: 0,
  data: {
    state: 0,
    stat: { favorite: 100, view: 9000 },
    pubdate: 1700000000,
    pages: [{ page: 1, cid: 22, part: "Song", duration: 120 }],
  },
};
const fetchResult =
  (body, status = 200) =>
  async () => ({ ok: status === 200, status, json: async () => body });
test("only fixed Bilibili video URLs and valid P numbers are accepted", () => {
  assert.deepEqual(checkIdentity(url + "?p=2"), { key: item.key, page: 2 });
  for (const value of [
    "https://evil.test/video/BV1fpv6BaEHD/",
    "javascript:alert(1)",
    url + "?p=0",
    url + "?p=abc",
  ])
    assert.equal(checkIdentity(value), null);
});
test("single upstream read supplies current weight and all part availability", async () => {
  let requests = 0;
  const result = await inspectVideo(item.key, {
    fetchImpl: async (...args) => {
      requests++;
      assert(args[0].startsWith("https://api.bilibili.com/"));
      return fetchResult(upstream)();
    },
  });
  const library = data(),
    counts = applyResourceInspection(library, item, result);
  assert.equal(requests, 1);
  assert.deepEqual(counts, { checked: 1, unavailable: 1, skipped: 0 });
  assert(library.videos[0].priority > 0 && library.videos[0].priority < 100);
  assert.equal(library.videos[0].weightMetadata.favorites, 100);
  assert(library.videos[0].tagIds.includes("off"));
  assert(!library.videos[0].tagIds.includes(unavailableTag));
  assert.equal(library.videos[1].available, false);
  assert(library.videos[1].tagIds.includes(unavailableTag));
  assert.equal(library.videos[1].priority, 42);
});
test("unavailable archive labels all selected parts, while successful recheck removes marker", async () => {
  const library = data();
  const missing = await inspectVideo(item.key, {
    fetchImpl: fetchResult({ code: -404 }),
  });
  assert.equal(applyResourceInspection(library, item, missing).unavailable, 2);
  const restored = await inspectVideo(item.key, {
    fetchImpl: fetchResult({
      ...upstream,
      data: {
        ...upstream.data,
        pages: [
          { page: 1, cid: 22 },
          { page: 2, cid: 33 },
        ],
      },
    }),
  });
  assert.equal(applyResourceInspection(library, item, restored).checked, 2);
  assert(
    library.videos.every(
      (v) => v.available && !v.tagIds.includes(unavailableTag),
    ),
  );
});
test("owner-only response marks every selected part unavailable with a specific persisted reason", async () => {
  const library = data(),
    result = await inspectVideo(item.key, {
      fetchImpl: fetchResult({ code: 62012, message: "62012", ttl: 1 }),
    });
  assert.deepEqual(result, {
    available: false,
    reason: "UP 主设置为仅自己可见",
    reasonCode: "owner_only",
    code: 62012,
  });
  assert.deepEqual(applyResourceInspection(library, item, result), {
    checked: 0,
    unavailable: 2,
    skipped: 0,
  });
  for (const video of library.videos) {
    assert.equal(video.available, false);
    assert(video.tagIds.includes(unavailableTag));
    assert.equal(video.resourceCheck.reasonCode, "owner_only");
    assert.equal(video.resourceCheck.upstreamCode, 62012);
    assert.equal(video.resourceCheck.reason, "UP 主设置为仅自己可见");
  }
  const restored = await inspectVideo(item.key, {
    fetchImpl: fetchResult(upstream),
  });
  applyResourceInspection(library, item, restored);
  assert.equal(library.videos[0].available, true);
  assert(!library.videos[0].tagIds.includes(unavailableTag));
  assert.equal(library.videos[0].resourceCheck.reasonCode, undefined);
  assert.equal(library.videos[0].resourceCheck.upstreamCode, undefined);
  assert.equal(library.videos[1].resourceCheck.reason, "所选分 P 不存在");
  assert.equal(library.videos[1].resourceCheck.reasonCode, undefined);
});
test("HTTP errors, challenges and unknown permission codes cannot be mistaken for owner-only visibility", async () => {
  for (const [body, status] of [
    [{ code: 62012 }, 404],
    [{ code: 62012 }, 429],
    [{ code: 62012, data: { v_voucher: "captcha" } }, 200],
    [{ code: -403 }, 200],
    [{ code: 62099 }, 200],
  ]) {
    await assert.rejects(
      inspectVideo(item.key, { fetchImpl: fetchResult(body, status) }),
    );
  }
  const missing = await inspectVideo(item.key, {
    fetchImpl: fetchResult({ code: -404 }),
  });
  assert.equal(missing.available, false);
  assert.equal(missing.reasonCode, undefined);
});
test("HTTP failures, voucher, wind control and incomplete responses never become unavailable", async () => {
  for (const [body, status] of [
    [{ code: -404 }, 404],
    [{ code: -412 }, 200],
    [{ code: -352 }, 200],
    [{ code: 0, data: { v_voucher: "captcha" } }, 200],
    [{ code: 0, data: { pages: [] } }, 200],
    [{ ...upstream, data: { ...upstream.data, stat: {} } }, 200],
  ])
    await assert.rejects(
      inspectVideo(item.key, { fetchImpl: fetchResult(body, status) }),
    );
  await assert.rejects(
    inspectVideo(item.key, {
      fetchImpl: async () => {
        throw Error("timeout");
      },
    }),
  );
});
test("stale URL and deleted resource do not get check results", () => {
  const library = data();
  library.videos[0].url += "?p=3";
  library.videos.pop();
  assert.deepEqual(
    applyResourceInspection(library, item, {
      available: false,
      reason: "Missing",
    }),
    { checked: 0, unavailable: 0, skipped: 2 },
  );
  assert(!library.tags.some((t) => t.id === unavailableTag));
});
test("failed check only advances task, without touching library or adding history", async () => {
  const queries = [];
  const job = { id: "j", status: "running", items: [item], completed: 0 };
  const client = {
    query: async (sql) => {
      queries.push(sql);
      return { rows: sql.startsWith("SELECT *") ? [job] : [] };
    },
    release() {},
  };
  await finishResourceCheck({ connect: async () => client }, job, item, {
    error: "timeout",
  });
  assert(queries.some((q) => q.startsWith("UPDATE resource_check_jobs")));
  assert(
    !queries.some(
      (q) => q.includes("library_state") || q.includes("library_history"),
    ),
  );
});
test("cancelled task discards in-flight results", async () => {
  const queries = [];
  const client = {
    query: async (sql) => {
      queries.push(sql);
      return {
        rows: sql.startsWith("SELECT *") ? [{ status: "cancelled" }] : [],
      };
    },
    release() {},
  };
  await finishResourceCheck(
    { connect: async () => client },
    { id: "j" },
    item,
    { available: false, reason: "Missing" },
  );
  assert(
    !queries.some((q) => q.startsWith("UPDATE") || q.includes("library_state")),
  );
});
test("submission groups selected parts into one archive task", async () => {
  let stored;
  const library = data();
  const client = {
    query: async (sql, args) => {
      if (sql.startsWith("SELECT data")) return { rows: [{ data: library }] };
      if (sql.startsWith("SELECT items")) return { rows: [] };
      if (sql.startsWith("INSERT INTO resource_check_jobs")) {
        stored = JSON.parse(args[1]);
        return {
          rows: [
            {
              id: args[0],
              items: stored,
              status: "queued",
              completed: 0,
              checked: 0,
              unavailable: 0,
              failed: 0,
              skipped: 0,
            },
          ],
        };
      }
      return { rows: [] };
    },
    release() {},
  };
  const result = await createResourceCheck(
    { connect: async () => client },
    ["a", "b", "a"],
    null,
  );
  assert.equal(result.total, 2);
  assert.equal(result.groups, 1);
  assert.equal(stored[0].resources.length, 2);
});
test("resource check API requires a logged-in account", async () => {
  const api = createTestApp({ query: async () => ({ rows: [] }) });
  for (const method of ["GET", "POST"]) {
    const response = await api.inject({
      url: "https://atlas.test/api/resource-checks",
      method,
      headers: { "Content-Type": "application/json" },
      ...(method === "POST"
        ? { payload: JSON.stringify({ videoIds: ["a"] }) }
        : {}),
    });
    assert.equal(response.statusCode, 401);
  }
});
test("submission excludes every unavailable marker before archive grouping", async () => {
  const library = data();
  library.videos[0].available = false;
  library.videos.push(
    { id: "c", url, tagIds: [unavailableTag] },
    { id: "d", url, tagIds: [], resourceCheck: { status: "unavailable" } },
  );
  let items;
  const client = {
    release() {},
    query: async (sql, args) => {
      if (sql.startsWith("SELECT data")) return { rows: [{ data: library }] };
      if (sql.startsWith("INSERT INTO resource_check_jobs")) {
        items = JSON.parse(args[1]);
        return {
          rows: [{ id: args[0], items, status: "queued", completed: 0 }],
        };
      }
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client };
  assert.equal(
    (await createResourceCheck(pool, ["a", "b", "c", "d"])).total,
    1,
  );
  assert.deepEqual(
    items[0].resources.map((r) => r.videoId),
    ["b"],
  );
  await assert.rejects(
    createResourceCheck(pool, ["a", "c", "d"]),
    /没有可检查/,
  );
});

test("manual submission includes private parts while still excluding other unavailable resources", async () => {
  const library = data();
  library.videos.forEach((video) => {
    video.available = false;
    video.tagIds = [unavailableTag];
    video.resourceCheck = { status: "unavailable", reasonCode: "owner_only" };
  });
  library.videos.push({
    id: "deleted",
    url,
    available: false,
    tagIds: [unavailableTag],
  });
  let stored;
  const query = async (sql, args) => {
    if (sql.startsWith("SELECT data")) return { rows: [{ data: library }] };
    if (sql.startsWith("INSERT INTO resource_check_jobs")) {
      stored = JSON.parse(args[1]);
      return {
        rows: [{ id: args[0], items: stored, status: "queued", completed: 0 }],
      };
    }
    return { rows: [] };
  };
  const job = await createResourceCheck(
    { connect: async () => ({ query, release() {} }) },
    ["a", "b", "deleted"],
    null,
  );
  assert.equal(job.total, 2);
  assert.equal(job.groups, 1);
  assert.deepEqual(
    stored[0].resources.map((resource) => resource.videoId),
    ["a", "b"],
  );
});
test("overlapping submissions reuse one running task and merge same archive pages", async () => {
  const library = data();
  let job = {
    id: "existing",
    status: "running",
    items: [{ ...item, resources: [item.resources[0]] }],
    completed: 0,
    checked: 0,
    unavailable: 0,
    failed: 0,
    skipped: 0,
  };
  let writes = 0;
  const client = {
    query: async (sql, args) => {
      if (sql.startsWith("SELECT data")) return { rows: [{ data: library }] };
      if (sql.startsWith("SELECT * FROM resource_check_jobs"))
        return { rows: [structuredClone(job)] };
      if (sql.startsWith("UPDATE resource_check_jobs SET items")) {
        job.items = JSON.parse(args[1]);
        writes++;
      }
      if (sql.startsWith("INSERT INTO resource_check_jobs"))
        throw Error("must merge");
      return { rows: [] };
    },
    release() {},
  };
  const pool = { connect: async () => client };
  const merged = await createResourceCheck(pool, ["a", "b", "b"], null);
  assert.equal(merged.id, "existing");
  assert.equal(merged.total, 2);
  assert.equal(merged.groups, 1);
  assert.equal(writes, 1);
  const duplicate = await createResourceCheck(pool, ["a", "b"], null);
  assert.equal(duplicate.id, "existing");
  assert.equal(writes, 1);
});
test("resource check ETA uses measured archive speed and resets on completed jobs", async () => {
  const { publicResourceCheck } =
    await import("../../dist/domains/resources/check-service.js");
  const row = {
    id: "j",
    status: "running",
    items: [item, item, item],
    completed: 1,
    elapsed_seconds: 8,
  };
  assert.equal(publicResourceCheck(row).estimated_seconds, 16);
  assert.equal(publicResourceCheck(row).estimate_provisional, false);
  assert.equal(
    publicResourceCheck({ ...row, items: [...row.items, item] })
      .estimated_seconds,
    24,
  );
  assert.equal(
    publicResourceCheck({ ...row, completed: 0, elapsed_seconds: 0 })
      .estimate_provisional,
    true,
  );
  assert.equal(
    publicResourceCheck({ ...row, status: "completed" }).estimated_seconds,
    0,
  );
});

test("daily inspection reads current archive and part titles without extra requests", async () => {
  const result = await inspectVideo(item.key, {
    fetchImpl: fetchResult({
      ...upstream,
      data: {
        ...upstream.data,
        title: "Song On/Off Vocal",
        pages: [{ page: 1, cid: 22, part: "Off Vocal", duration: 120 }],
      },
    }),
  });
  assert.equal(result.title, "Song On/Off Vocal");
  assert.equal(result.pages[0].part, "Off Vocal");
  assert.equal(result.pages[0].cid, "22");
});

test("reordered On/Off pages follow stable CID and refresh URLs and labels atomically", () => {
  const library = data();
  Object.assign(library.videos[0], {
    title: "Song / On Vocal",
    sourceTitle: "Song",
    sourcePartTitle: "On Vocal",
    tagIds: ["on", "pending-review", "custom"],
    resourceCheck: { cid: "22" },
  });
  Object.assign(library.videos[1], {
    title: "Song / Off Vocal",
    sourceTitle: "Song",
    sourcePartTitle: "Off Vocal",
    tagIds: ["off"],
    resourceCheck: { cid: "33" },
  });
  const result = {
    available: true,
    title: "Song On/Off Vocal",
    pages: [
      { page: 1, cid: "33", part: "Off Vocal" },
      { page: 2, cid: "22", part: "On Vocal" },
    ],
  };
  assert.equal(applyResourceInspection(library, item, result).checked, 2);
  const [on, off] = library.videos;
  assert.equal(new URL(on.url).searchParams.get("p"), "2");
  assert.equal(new URL(off.url).searchParams.get("p"), "1");
  assert.equal(on.resourceCheck.cid, "22");
  assert.equal(off.resourceCheck.cid, "33");
  assert.equal(on.sourcePartTitle, "On Vocal");
  assert.equal(off.sourcePartTitle, "Off Vocal");
  assert(on.tagIds.includes("on"));
  assert(!on.tagIds.includes("off"));
  assert(off.tagIds.includes("off"));
  assert(!off.tagIds.includes("on"));
  assert(on.tagIds.includes("custom"));
  assert(on.tagIds.includes("pending-review"));
});

test("changed part labels without prior CID and replaced CID reidentify vocal at the current page", () => {
  for (const oldCid of [undefined, "999"]) {
    const library = data();
    Object.assign(library.videos[0], {
      sourceTitle: "Song On/Off Vocal",
      sourcePartTitle: "On Vocal",
      tagIds: ["on", "vocal-pending-confirmation", "custom"],
      resourceCheck: oldCid ? { cid: oldCid } : undefined,
    });
    applyResourceInspection(
      library,
      { ...item, resources: [item.resources[0]] },
      {
        available: true,
        title: "Song On/Off Vocal",
        pages: [
          { page: 1, cid: "22", part: "Off Vocal" },
          { page: 2, cid: "33", part: "On Vocal" },
        ],
      },
    );
    const video = library.videos[0];
    assert.equal(video.sourcePartTitle, "Off Vocal");
    assert(video.tagIds.includes("off"));
    assert(!video.tagIds.includes("on"));
    assert(!video.tagIds.includes("vocal-pending-confirmation"));
    assert(video.tagIds.includes("custom"));
  }
});

test("title changes clear obsolete vocal evidence, while unchanged titles preserve manual labels", () => {
  const library = data(),
    target = { ...item, resources: [item.resources[0]] },
    video = library.videos[0];
  Object.assign(video, {
    sourceTitle: "Song Off Vocal",
    sourcePartTitle: "Song",
    title: "Custom caption",
    tagIds: ["off", "pending-review"],
  });
  const result = {
    available: true,
    title: "Song Off Vocal",
    pages: [{ page: 1, cid: "22", part: "Song" }],
  };
  applyResourceInspection(library, target, result);
  assert.equal(video.title, "Custom caption");
  assert(video.tagIds.includes("off"));
  result.title = "Song";
  applyResourceInspection(library, target, result);
  assert.equal(video.title, "Song");
  assert(video.tagIds.includes("vocal-unmarked"));
  assert(!video.tagIds.includes("off"));
  assert(video.tagIds.includes("pending-review"));
  result.title = "Song On Vocal";
  applyResourceInspection(library, target, result);
  assert(video.tagIds.includes("on"));
  assert(!video.tagIds.includes("vocal-unmarked"));
});

test("missing archive title or part title does not erase saved titles or vocal labels", () => {
  for (const result of [
    { available: true, pages: [{ page: 1, cid: "22", part: "Off Vocal" }] },
    { available: true, title: "Song", pages: [{ page: 1, cid: "22" }] },
  ]) {
    const library = data(),
      video = library.videos[0];
    Object.assign(video, {
      title: "Saved",
      sourceTitle: "Saved",
      sourcePartTitle: "On Vocal",
      tagIds: ["on"],
    });
    applyResourceInspection(
      library,
      { ...item, resources: [item.resources[0]] },
      result,
    );
    assert.equal(video.title, "Saved");
    assert(video.tagIds.includes("on"));
  }
});

test("legacy unchanged titles establish source metadata without resetting manual vocal labels", () => {
  const library = data(),
    video = library.videos[0];
  Object.assign(video, { title: "Song", tagIds: ["on", "custom"] });
  const target = { ...item, resources: [item.resources[0]] };
  applyResourceInspection(library, target, {
    available: true,
    title: "Song",
    pages: [{ page: 1, cid: "22", part: "Original" }],
  });
  assert.deepEqual(video.tagIds, ["on", "custom"]);
  assert.equal(video.sourceTitle, "Song");
  assert.equal(video.sourcePartTitle, "Original");
  applyResourceInspection(library, target, {
    available: true,
    title: "Song",
    pages: [{ page: 1, cid: "22", part: "Off Vocal" }],
  });
  assert(video.tagIds.includes("off"));
  assert(!video.tagIds.includes("on"));
});

test("blank legacy part metadata is baselined without erasing saved labels", () => {
  for (const label of ["on", "off", "vocal-pending-confirmation"])
    for (const previousCid of [undefined, "22"])
      for (const previousPart of ["", "  ", undefined, null]) {
        const library = data(),
          video = library.videos[0];
        Object.assign(video, {
          title: "Song",
          sourceTitle: "Song",
          sourcePartTitle: previousPart,
          tagIds: [label, "custom"],
          resourceCheck: previousCid ? { cid: previousCid } : undefined,
        });
        const target = { ...item, resources: [item.resources[0]] };
        applyResourceInspection(library, target, {
          available: true,
          title: "Song",
          pages: [{ page: 1, cid: "22", part: "Song" }],
        });
        assert.deepEqual(video.tagIds, [label, "custom"]);
        assert.equal(video.sourcePartTitle, "Song");
        applyResourceInspection(library, target, {
          available: true,
          title: "New title",
          pages: [{ page: 1, cid: "22", part: "Off Vocal" }],
        });
        assert.deepEqual(video.tagIds, ["custom", "off"]);
        assert.equal(video.title, "New title");
      }
});

test("a slash inside a single-part archive title is not legacy part metadata", () => {
  const library = data(),
    video = library.videos[0];
  Object.assign(video, {
    title: "Song / Artist",
    sourceTitle: "Song / Artist",
    sourcePartTitle: "",
    tagIds: ["on", "custom"],
    resourceCheck: { cid: "22" },
  });
  applyResourceInspection(
    library,
    { ...item, resources: [item.resources[0]] },
    {
      available: true,
      title: "Song / Artist",
      pages: [{ page: 1, cid: "22", part: "Original" }],
    },
  );
  assert.deepEqual(video.tagIds, ["on", "custom"]);
  assert.equal(video.sourcePartTitle, "Original");
});

test("legacy composite titles still detect real part changes even with an empty source part", () => {
  const library = data(),
    video = library.videos[0];
  Object.assign(video, {
    title: "Song / On Vocal",
    sourceTitle: "Song",
    sourcePartTitle: "",
    tagIds: ["on", "custom"],
    resourceCheck: { cid: "22" },
  });
  applyResourceInspection(
    library,
    { ...item, resources: [item.resources[0]] },
    {
      available: true,
      title: "Song",
      pages: [{ page: 1, cid: "22", part: "Off Vocal" }],
    },
  );
  assert.deepEqual(video.tagIds, ["custom", "off"]);
});

test("unmarked audio can still acquire explicit title evidence during checks", () => {
  const library = data(),
    video = library.videos[0];
  Object.assign(video, {
    title: "Song",
    sourceTitle: "Song",
    sourcePartTitle: "Song",
    tagIds: ["vocal-unmarked", "custom"],
    resourceCheck: { cid: "22" },
  });
  applyResourceInspection(
    library,
    { ...item, resources: [item.resources[0]] },
    {
      available: true,
      title: "Song",
      pages: [{ page: 1, cid: "22", part: "Off Vocal" }],
    },
  );
  assert.deepEqual(video.tagIds, ["custom", "off"]);
});

test("resource inspector recovers 412 through signed visitor details and preserves both part CIDs", async () => {
  const calls = [];
  const fetchImpl = async (raw, options) => {
    const url = new URL(raw);
    calls.push(url.pathname);
    if (url.pathname === "/x/web-interface/view")
      return new Response("blocked", { status: 412 });
    if (url.hostname === "www.bilibili.com")
      return new Response("", {
        headers: { "set-cookie": "buvid3=anonymous; Path=/" },
      });
    if (url.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_4: "four" } });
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
    assert.match(url.searchParams.get("w_rid"), /^[a-f0-9]{32}$/);
    assert.match(options.headers.Cookie, /buvid4=four/);
    return Response.json({
      ...upstream,
      data: {
        ...upstream.data,
        title: "Song On/Off Vocal",
        pages: [
          { page: 1, cid: 33, part: "Off Vocal" },
          { page: 2, cid: 22, part: "On Vocal" },
        ],
      },
    });
  };
  let active = false,
    admitted = 0;
  const policy = {
    run: async (operation) => {
      assert.equal(active, false, "must not nest policy admissions");
      active = true;
      admitted++;
      try {
        return await operation();
      } finally {
        active = false;
      }
    },
  };
  const result = await inspectVideo(item.key, { fetchImpl, policy });
  assert.equal(result.available, true);
  assert.equal(result.pages.length, 2);
  assert.equal(result.pages[0].cid, "33");
  assert.equal(result.pages[1].cid, "22");
  assert.equal(admitted, calls.length);
  const library = data();
  applyResourceInspection(library, item, result);
  assert(library.videos[0].tagIds.includes("off"));
  assert(library.videos[1].tagIds.includes("on"));
});

for (const code of [62012, -404, 62002, 62004])
  test(
    "signed fallback preserves real unavailable response " + code,
    async () => {
      const fetchImpl = async (raw) => {
        const url = new URL(raw);
        if (url.pathname === "/x/web-interface/view")
          return new Response("", { status: 412 });
        if (url.hostname === "www.bilibili.com")
          return new Response("", {
            headers: { "set-cookie": "buvid3=three; Path=/" },
          });
        if (url.pathname === "/x/frontend/finger/spi")
          return Response.json({ code: 0, data: { b_4: "four" } });
        if (url.pathname === "/x/web-interface/nav")
          return Response.json({
            code: 0,
            data: {
              wbi_img: {
                img_url: "https://x/" + "a".repeat(32) + ".png",
                sub_url: "https://x/" + "b".repeat(32) + ".png",
              },
            },
          });
        return Response.json({ code });
      };
      const result = await inspectVideo(item.key, { fetchImpl });
      assert.equal(result.available, false);
      assert.equal(result.code, code);
    },
  );
