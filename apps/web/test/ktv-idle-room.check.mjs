// 点歌时发现房间太久没有动静：网页的点歌流程接真实的服务端接口，点歌平台用内存里的假房间
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createPinia, setActivePinia } from "pinia";
import { createKtvClient } from "../../server/dist/modules/ktv/client.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import { useKtvStore } from "../src/features/ktv/ktv-store.ts";

const hour = 60 * 60 * 1000;

/** 已连着 old 房间的网页；answer 是用户在连接窗口里的操作，返回是否确认 */
async function setup(t, answer) {
  const rooms = new Map(
    ["old", "new"].map((id) => [
      id,
      { uuid: randomUUID(), queued: [], sung: [], updatedAt: Date.now() },
    ]),
  );
  const platform = {
    readRoom: async (id) => rooms.get(id),
    async addSongs(id, songs) {
      const room = rooms.get(id);
      room.queued.push(...songs);
      room.updatedAt = Date.now();
      return { addedIds: songs.map((song) => song.id), skippedIds: [] };
    },
  };
  const api = createTestApp(
    {},
    {
      ktv: createKtvClient({
        platform,
        verifyResource: async () => {},
        roomIdleHours: 1,
      }),
    },
  );
  t.after(() => api.close());
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    const response = await api.inject({
      url: "http://atlas.test" + url,
      method,
      headers: {
        host: "atlas.test",
        origin: "http://atlas.test",
        "content-type": "application/json",
      },
      payload: body,
    });
    return new Response(response.body, { status: response.statusCode });
  });

  setActivePinia(createPinia());
  const ktv = useKtvStore();
  const asked = [];
  ktv.initialize(
    true,
    async () => false,
    async (reason) => {
      asked.push(reason);
      return answer(ktv);
    },
    () => {},
  );
  await ktv.connect("old", "旧名字");
  // 连接和房间的最近一次变动都已经过去很久
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 5 * hour });
  const queued = (id) =>
    rooms.get(id).queued.map((song) => [song.title, song.addedBy]);
  return { ktv, asked, queued };
}

const choice = (n) => ({
  video: {
    id: "v" + n,
    title: "歌" + n,
    partTitle: "",
    url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=" + n,
    available: true,
    status: "reviewed",
  },
  trackTitle: "歌" + n,
  picks: [],
});
const choices = (count) =>
  Array.from({ length: count }, (_, i) => choice(i + 1));

test("确认时换了房间和名字：这首和等待期间点的歌都进新房间，只问一次", async (t) => {
  const { ktv, asked, queued } = await setup(t, async (ktv) => {
    await ktv.connect("new", "新名字");
    return true;
  });
  await Promise.all([ktv.addVideo(choice(1)), ktv.addVideo(choice(2))]);
  assert.deepEqual(asked, ["房间 old 已 5 小时没有动静"]);
  assert.deepEqual(queued("old"), []);
  assert.deepEqual(queued("new"), [
    ["歌1", "新名字"],
    ["歌2", "新名字"],
  ]);
});

test("取消后这首和等待期间点的歌都不点；再点时确认旧房间，用新填的名字", async (t) => {
  let confirmed = false;
  const { ktv, asked, queued } = await setup(t, async (ktv) => {
    if (confirmed) await ktv.connect("old", "新名字");
    return confirmed;
  });
  await Promise.all([ktv.addVideo(choice(1)), ktv.addVideo(choice(2))]);
  assert.equal(asked.length, 1);
  assert.equal(ktv.room.roomId, "old");
  assert.deepEqual(queued("old"), []);

  confirmed = true;
  await ktv.addVideo(choice(1));
  assert.equal(asked.length, 2);
  assert.deepEqual(queued("old"), [["歌1", "新名字"]]);
});

test("批量点歌只问一次；取消时保留进度，继续点歌并确认后全部进确认的房间", async (t) => {
  let confirmed = false;
  const { ktv, asked, queued } = await setup(t, async (ktv) => {
    if (confirmed) await ktv.connect("new", "新名字");
    return confirmed;
  });
  await ktv.queueBatch(choices(25));
  assert.equal(asked.length, 1);
  assert.equal(ktv.canResume, true);

  confirmed = true;
  await ktv.resumeBatch();
  assert.equal(asked.length, 2);
  assert.deepEqual(queued("old"), []);
  assert.deepEqual(
    queued("new"),
    choices(25).map(({ trackTitle }) => [trackTitle, "新名字"]),
  );
});
