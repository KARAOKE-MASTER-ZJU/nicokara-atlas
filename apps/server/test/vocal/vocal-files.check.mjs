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
import { tmpdir } from "node:os";
import {
  cachedAudio,
  cleanupVocalAudio,
  vocalAudioDirectory,
} from "../../dist/modules/vocal/audio/cache.js";

const video = "https://www.bilibili.com/video/BV1abc/";
test("audio cache and cleanup keep different parts of a video independent", async () => {
  const work = await realpath(
    await mkdtemp(path.join(tmpdir(), "atlas-vocal-")),
  );
  try {
    const first = vocalAudioDirectory(work, video + "?p=1");
    const second = vocalAudioDirectory(work, video + "?p=2");
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    const source = path.join(second, "source.m4a");
    await writeFile(source, "fixture");
    await writeFile(path.join(second, "download-path.txt"), source);
    await writeFile(path.join(first, "download-path.txt"), source);
    assert.equal(await cachedAudio(second), source);
    assert.equal(await cachedAudio(first), null);
    await cleanupVocalAudio(work, video + "?p=1");
    await assert.rejects(stat(first), { code: "ENOENT" });
    assert.equal(await cachedAudio(second), source);
    await rm(source);
    assert.equal(await cachedAudio(second), null);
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
