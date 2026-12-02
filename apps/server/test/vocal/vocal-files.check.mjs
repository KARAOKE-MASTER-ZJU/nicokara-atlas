import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  stat,
  rm,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import {
  vocalAudioDirectory,
  cleanupVocalAudio,
} from "../../dist/domains/vocal/files.js";
import { runVocalQueue } from "../../dist/domains/vocal/runner.js";

const url = "https://www.bilibili.com/video/BV1abc/?p=2";
for (const outcome of [
  "success",
  "download-failure",
  "inference-failure",
  "paused",
  "skipped",
  "write-failure",
  "restart-download",
  "restart-inference",
])
  test(`audio directory is removed after ${outcome}`, async () => {
    await mkdir(path.resolve("outputs"), { recursive: true });
    const work = await realpath(
      await mkdtemp(path.resolve("outputs/vocal-cleanup-test-")),
    );
    const directory = vocalAudioDirectory(work, url),
      neighbor = vocalAudioDirectory(work, url.replace("p=2", "p=3"));
    await mkdir(directory, { recursive: true });
    await mkdir(neighbor, { recursive: true });
    await writeFile(path.join(directory, "source.m4a"), "audio");
    await writeFile(path.join(directory, "source.info.json"), "{}");
    await writeFile(path.join(directory, "download.part"), "partial");
    const item = { videoId: "video", url, title: "Test" },
      job = {
        id: "job",
        status: "queued",
        items: [item],
        completed: 0,
        current_attempts: 0,
      };
    let saved = 0,
      released = false;
    const shutdown = new AbortController();
    let refunds = 0;
    const query = async (sql) => {
      if (sql.includes("pg_try_advisory_lock"))
        return { rows: [{ locked: true }] };
      if (sql.startsWith("SELECT * FROM vocal_jobs")) return { rows: [job] };
      if (sql.includes("SET status='running'")) job.status = "running";
      if (sql.includes("current_attempts=current_attempts+1"))
        job.current_attempts++;
      if (sql.includes("current_attempts=GREATEST")) {
        refunds++;
        job.current_attempts--;
      }
      if (sql.startsWith("SELECT data"))
        return {
          rows: [
            {
              data: {
                videos: [
                  {
                    id: "video",
                    url,
                    tagIds: outcome === "skipped" ? ["on"] : ["vocal-unmarked"],
                  },
                ],
              },
            },
          ],
        };
      return { rows: [] };
    };
    try {
      const operation = runVocalQueue(
        {
          query,
          connect: async () => ({
            query,
            release() {
              released = true;
            },
          }),
        },
        {
          workDirectory: work,
          memory: async () => 2000,
          signal: shutdown.signal,
          prepare: async (_item, signal) => {
            if (outcome === "download-failure") throw Error("download failed");
            if (outcome === "restart-download") {
              shutdown.abort();
              signal.throwIfAborted();
            }
            if (outcome === "paused") {
              job.status = "paused";
              await new Promise((resolve) =>
                signal.addEventListener("abort", resolve, { once: true }),
              );
              signal.throwIfAborted();
            }
            return {
              source: path.join(directory, "source.m4a"),
              directory,
              duration: 100,
              needsReview: false,
            };
          },
          modelFactory: () => ({
            infer: async () => {
              if (outcome === "restart-inference") {
                shutdown.abort();
                throw Error("model stopped");
              }
              if (outcome === "inference-failure")
                throw Error("inference failed");
              return { mean: 0.001, coverage: 0, durationSeconds: 100 };
            },
            close() {},
          }),
          finish: async (_pool, _job, _item, result) => {
            assert((await stat(path.join(directory, "source.m4a"))).isFile());
            if (outcome === "write-failure")
              throw Error("database unavailable");
            saved++;
            job.completed = 1;
            job.status = "completed";
            if (["download-failure", "inference-failure"].includes(outcome))
              assert(result.error);
          },
        },
      );
      if (outcome === "write-failure")
        await assert.rejects(operation, /database unavailable/);
      else await operation;
      await assert.rejects(stat(directory), { code: "ENOENT" });
      assert((await stat(neighbor)).isDirectory());
      assert(released);
      assert.equal(
        saved,
        [
          "write-failure",
          "paused",
          "restart-download",
          "restart-inference",
        ].includes(outcome)
          ? 0
          : 1,
      );
      assert.equal(refunds, outcome.startsWith("restart-") ? 1 : 0);
      if (outcome.startsWith("restart-")) {
        assert.equal(job.current_attempts, 0);
        assert.equal(job.completed, 0);
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
test("invalid URLs cannot select a directory to remove", async () => {
  for (const input of [
    "file:///etc/passwd",
    "https://evil.test/video/BV1abc/",
    "../../",
  ])
    await assert.rejects(
      cleanupVocalAudio(path.resolve("outputs"), input),
      /不支持/,
    );
});
