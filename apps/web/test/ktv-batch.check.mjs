// 批量点歌在浏览器里分批提交的行为：用假的点歌平台（按 id 去重、整批校验）检查结果
import test from "node:test";
import assert from "node:assert/strict";
import {
  newBatch,
  sendBatch,
  SONGS_PER_REQUEST as PER,
} from "../src/domain/ktv/batch.ts";

const songs = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: "song-" + i,
    title: "Song " + i,
    url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=" + (i + 1),
    addedBy: "用户",
  }));

function fakePlatform({ reject = new Set(), failTimes = 0, lose = 0 } = {}) {
  const queued = [];
  const requests = [];
  let failures = 0,
    lost = 0;
  return {
    queued,
    requests,
    async send(batch) {
      requests.push(batch.length);
      if (failures++ < failTimes)
        throw {
          message: "点歌平台暂时不可用",
          status: 502,
          code: "KTV_UNCERTAIN",
        };
      const index = batch.findIndex((song) => reject.has(song.id));
      if (index !== -1) throw { message: "歌曲名称不合法", status: 400, index };
      for (const song of batch)
        if (!queued.some((q) => q.id === song.id)) queued.push(song);
      if (lost++ < lose)
        throw { message: "网络中断", status: 0, code: "KTV_UNCERTAIN" };
      return batch.map((song) => song.id);
    },
  };
}
const noSleep = { sleep: async () => {} };

test("按每批上限顺序提交，房间里的顺序与选择顺序一致", async () => {
  const platform = fakePlatform();
  const all = songs(PER * 2 + 5);
  const result = await sendBatch(
    newBatch("b", "room", "uuid", all),
    platform.send,
    noSleep,
  );
  assert.equal(result.kind, "done");
  assert.equal(result.state.succeeded, PER * 2 + 5);
  assert.deepEqual(platform.requests, [PER, PER, 5]);
  assert.deepEqual(
    platform.queued.map((s) => s.id),
    all.map((s) => s.id),
  );
});

test("某一首不合法：那一首记为失败，同一批其余的照常加入", async () => {
  const platform = fakePlatform({ reject: new Set(["song-3"]) });
  const result = await sendBatch(
    newBatch("b", "room", "uuid", songs(5)),
    platform.send,
    noSleep,
  );
  assert.equal(result.kind, "done");
  assert.equal(result.state.succeeded, 4);
  assert.deepEqual(result.state.failed, [
    { index: 3, message: "歌曲名称不合法" },
  ]);
  assert.deepEqual(
    platform.queued.map((s) => s.id),
    ["song-0", "song-1", "song-2", "song-4"],
  );
});

test("响应丢了也不会重复点歌：重试同一批时已加入的被跳过", async () => {
  const platform = fakePlatform({ lose: 1 });
  const result = await sendBatch(
    newBatch("b", "room", "uuid", songs(3)),
    platform.send,
    noSleep,
  );
  assert.equal(result.kind, "done");
  assert.equal(result.state.succeeded, 3);
  assert.equal(platform.queued.length, 3);
});

test("连续结果不明就暂停，保存的进度可以接着点完", async () => {
  const platform = fakePlatform({ failTimes: 3 });
  const saved = [];
  const paused = await sendBatch(
    newBatch("b", "room", "uuid", songs(25)),
    platform.send,
    { ...noSleep, progress: (state) => saved.push(state) },
  );
  assert.equal(paused.kind, "paused");
  assert.equal(paused.state.remaining.length, 25);
  const resumed = await sendBatch(paused.state, platform.send, noSleep);
  assert.equal(resumed.kind, "done");
  assert.equal(resumed.state.succeeded, 25);
  assert.equal(platform.queued.length, 25);
});

test("房间更换或用户断开时停下，剩下的不再提交", async () => {
  let calls = 0;
  const changed = await sendBatch(
    newBatch("b", "room", "uuid", songs(PER + 10)),
    async (batch) => {
      if (calls++ === 1)
        throw { message: "房间已更换", status: 409, code: "KTV_ROOM_CHANGED" };
      return batch.map((s) => s.id);
    },
    noSleep,
  );
  assert.equal(changed.kind, "room-changed");
  assert.equal(changed.state.succeeded, PER);
  assert.equal(changed.state.remaining.length, 10);

  let stop = false;
  const stopped = await sendBatch(
    newBatch("b", "room", "uuid", songs(PER + 10)),
    async (batch) => {
      stop = true;
      return batch.map((s) => s.id);
    },
    { ...noSleep, shouldStop: () => stop },
  );
  assert.equal(stopped.kind, "stopped");
  assert.equal(stopped.state.remaining.length, 10);
});
