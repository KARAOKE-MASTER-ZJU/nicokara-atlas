import assert from "node:assert/strict";
import test from "node:test";
import { apply } from "@atlas/shared/rules/library-changes";
import {
  conflictKey,
  libraryMerge,
  resolveLibraryMerge,
} from "../../apps/web/src/domain/library/sync-merge.ts";
import { ApiError } from "../../apps/web/src/services/api/http.ts";
import { createLibrarySync } from "../../apps/web/src/services/sync/library-sync.ts";

function library(title, aliases = []) {
  return {
    tags: [],
    tracks: [{ id: "s", title, aliases, tagIds: [] }],
    versions: [],
    videos: [],
  };
}
function harness(options = {}) {
  const base = { version: "base", document: library("原歌名") };
  let remote = base,
    committed,
    storage,
    paused = false,
    state;
  const commit = (document, baseline, dirty) => {
    storage = {
      stored: JSON.stringify(document),
      document,
      baseline,
      dirty,
      version: JSON.parse(baseline ?? "null")?.version ?? null,
    };
    committed = { document, cache: storage };
  };
  const save = (document) => commit(document, storage.baseline, true);
  commit(
    library("第一次保存"),
    JSON.stringify({ version: base.version, data: base.document }),
    true,
  );
  const sync = createLibrarySync({
    read: () => committed,
    write: async (expected, document, baseline, dirty) => {
      if (paused || expected !== storage) return false;
      commit(document, baseline, dirty);
      return true;
    },
    paused: () => paused,
    signedIn: () => true,
    online: () => true,
    onState: (status) => {
      state = status;
    },
    api: {
      read: async () => remote,
      readVersion: async (version) => (version === base.version ? base : null),
      patch: async (from, changes) => {
        await options.onPatch?.(from, changes);
        const merged = apply(remote.document, changes);
        if (merged.conflicts.length)
          throw new ApiError("当前曲库字段冲突", 409, "LIBRARY_CONFLICT");
        remote = { version: remote.version + "-latest", document: merged.data };
        return remote;
      },
      replace: async (document, expectedVersion) => {
        await options.onReplace?.(expectedVersion);
        if (remote?.version !== expectedVersion)
          throw new ApiError("版本变化", 409, "LIBRARY_CONFLICT");
        remote = { version: "replaced", document };
        return remote;
      },
    },
  });
  return {
    sync,
    save,
    commit,
    read: () => committed,
    remote: () => remote,
    status: () => state.status,
    pause: (value) => {
      paused = value;
    },
    moveRemote: (value) => {
      remote = value;
    },
    base,
  };
}

test("同步响应晚于下一次保存时，已提交的新编辑按顺序续传，不并发写云端", async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  let active = 0,
    peak = 0;
  const env = harness({
    onPatch: async (from) => {
      peak = Math.max(peak, ++active);
      try {
        if (from.version === "base") {
          entered.resolve();
          await release.promise;
        }
      } finally {
        active--;
      }
    },
  });
  const first = env.sync.run();
  await entered.promise;
  env.pause(true);
  env.save(library("第二次保存"));
  const followUp = env.sync.run();
  release.resolve();
  await Promise.all([first, followUp]);
  assert.equal(env.read().document.tracks[0].title, "第二次保存");
  assert.equal(env.read().cache.dirty, true);
  assert.equal(env.remote().document.tracks[0].title, "第一次保存");
  env.pause(false);
  assert.equal(await env.sync.run(), true);
  assert.equal(env.remote().document.tracks[0].title, "第二次保存");
  assert.equal(env.read().cache.dirty, false);
  assert.equal(peak, 1);
});

test("暂时失败不修改已保存曲库与原同步基准，重试后才清除 dirty", async () => {
  let failing = true;
  const env = harness({
    onPatch: () => {
      if (failing) throw new ApiError("服务暂不可用", 503);
    },
  });
  const before = structuredClone(env.read());
  assert.equal(await env.sync.run(), false);
  assert.equal(env.status(), "error");
  assert.deepEqual(env.read(), before);
  assert.equal(env.remote().document.tracks[0].title, "原歌名");
  failing = false;
  assert.equal(await env.sync.run(), true);
  assert.equal(env.read().cache.dirty, false);
  assert.equal(env.remote().document.tracks[0].title, "第一次保存");
});

test("仅有旧版基准版本时可取回历史；历史遗失则保留本机并等待确认", async () => {
  const env = harness();
  const original = env.base;
  env.commit(
    library("旧版已保存"),
    JSON.stringify({ version: original.version }),
    true,
  );
  env.moveRemote({
    version: "other",
    document: library("原歌名", ["其他用户新别名"]),
  });
  assert.equal(await env.sync.run(), true);
  assert.deepEqual(
    env.remote().document,
    library("旧版已保存", ["其他用户新别名"]),
  );

  env.commit(
    library("无法确定历史基准"),
    JSON.stringify({ version: "expired" }),
    true,
  );
  assert.equal(await env.sync.run(), false);
  assert.equal(env.status(), "conflict");
  assert.equal(env.read().cache.dirty, true);
  assert.deepEqual(
    env.remote().document,
    library("旧版已保存", ["其他用户新别名"]),
  );
});

test("云端不支持增量写入时，完整写入仍携带确切版本并拒绝覆盖更新后的云端", async () => {
  const env = harness({
    onPatch: () => {
      throw new ApiError("尚不支持增量", 405);
    },
    onReplace: (version) => assert.equal(version, "base"),
  });
  env.moveRemote({ version: "newer", document: library("别人已更新") });
  assert.equal(await env.sync.run(), false);
  assert.equal(env.status(), "conflict");
  assert.equal(env.read().cache.dirty, true);
  assert.equal(env.remote().document.tracks[0].title, "别人已更新");
});

test("字段选择只适用于用户看到的值，其他字段的远端改动仍保留", () => {
  const base = library("原歌名"),
    local = library("本机歌名"),
    remote = library("远端歌名", ["远端别名"]);
  const { conflicts } = libraryMerge(base, local, remote);
  const selections = new Map(
    conflicts.map((issue) => [
      conflictKey(issue),
      { use: "local", local: issue.local, remote: issue.remote },
    ]),
  );
  assert.deepEqual(
    resolveLibraryMerge(base, local, remote, selections),
    library("本机歌名", ["远端别名"]),
  );
  assert.throws(
    () =>
      resolveLibraryMerge(base, local, library("更晚的远端歌名"), selections),
    /冲突内容已有更新/,
  );
});
