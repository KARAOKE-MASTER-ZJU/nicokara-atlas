import type { VideoView, Weighted } from "@atlas/bilibili";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createPool } from "../infra/db/database.js";
import { readLibrary } from "../modules/library/read.js";
import { saveLibraryChanges } from "../modules/library/write.js";
import { applyVideoWeight, WEIGHT_VERSION } from "@atlas/bilibili";

interface RefreshCheckpoint {
  version: string;
  items: Record<
    string,
    Weighted & { parts: { page?: number; part?: string }[] }
  >;
  failures: Record<string, { message: string; attempts: number }>;
  startedAt: string;
  status?: string;
  finishedAt?: string;
  error?: string;
}
export async function main(_args: readonly string[]) {
  const directory =
    process.env.WEIGHT_REFRESH_DIR ||
    "/var/lib/nicokara-migration/weights-favorites-v1";
  fs.mkdirSync(directory, { recursive: true });
  const progressPath = path.join(directory, "progress.json");
  const state: RefreshCheckpoint = fs.existsSync(progressPath)
    ? JSON.parse(fs.readFileSync(progressPath, "utf8"))
    : {
        version: WEIGHT_VERSION,
        items: {},
        failures: {},
        startedAt: new Date().toISOString(),
      };
  if (state.version !== WEIGHT_VERSION) throw Error("Refresh version mismatch");
  const pool = createPool(),
    batch = new Set<string>();
  let total = 0,
    processed = 0;
  const persist = () => {
    fs.writeFileSync(
      progressPath + ".tmp",
      JSON.stringify({
        ...state,
        total,
        processed,
        updatedAt: new Date().toISOString(),
      }),
    );
    fs.renameSync(progressPath + ".tmp", progressPath);
  };
  async function applyBatch() {
    if (!batch.size) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = (await readLibrary(pool))!,
        changes = [];
      for (const video of current.data.videos) {
        const bvid = video.url.match(/BV[0-9A-Za-z]{10}/u)?.[0];
        if (!bvid || !batch.has(bvid)) continue;
        const item = state.items[bvid];
        const fields = (
          [
            ["priority", item.videoWeight],
            ["weightMetadata", item.weightMetadata],
          ] as const
        )
          .filter(
            ([field, value]) =>
              JSON.stringify(video[field]) !== JSON.stringify(value),
          )
          .map(([field, value]) => ({
            field,
            before: Object.hasOwn(video, field) ? { value: video[field] } : {},
            after: { value },
          }));
        if (fields.length)
          changes.push({
            group: "videos",
            id: video.id,
            type: "update",
            fields,
          });
      }
      try {
        if (changes.length) await saveLibraryChanges(pool, changes);
        batch.clear();
        return;
      } catch (error) {
        if ((error as { status?: number }).status !== 409 || attempt === 2)
          throw error;
      }
    }
  }
  try {
    const current = (await readLibrary(pool))!,
      versions = new Map(current.data.versions.map((v) => [v.id, v.trackId])),
      groups = new Map<string, Set<string | undefined>>();
    for (const video of current.data.videos) {
      const bvid = video.url.match(/BV[0-9A-Za-z]{10}/u)?.[0];
      if (!bvid) continue;
      if (!groups.has(bvid)) groups.set(bvid, new Set());
      groups.get(bvid)!.add(versions.get(video.songVersionId));
    }
    total = groups.size;
    state.status = "running";
    persist();
    for (let pass = 0; pass < 3; pass++) {
      for (const [bvid, trackIds] of groups) {
        if (state.items[bvid]) {
          if (pass === 0) {
            processed++;
            batch.add(bvid);
            if (batch.size >= 100) await applyBatch();
          }
          continue;
        }
        try {
          const response = await fetch(
            "https://api.bilibili.com/x/web-interface/view?bvid=" + bvid,
            {
              signal: AbortSignal.timeout(15000),
              headers: {
                "User-Agent": "Mozilla/5.0",
                Referer: "https://www.bilibili.com/",
              },
            },
          );
          const body = (await response.json()) as {
            code: number;
            data: VideoView;
          };
          if (
            !response.ok ||
            body.code !== 0 ||
            !Number.isFinite(body.data?.stat?.favorite) ||
            !body.data?.pubdate
          )
            throw Error("HTTP " + response.status + " / code " + body.code);
          const data = body.data,
            item = applyVideoWeight({
              favorites: data.stat!.favorite!,
              publishedDate: data.pubdate,
              parts: data.pages || [],
            });
          if (item.weightMetadata.songCount < trackIds.size) {
            item.weightMetadata.songCount = trackIds.size;
            Object.assign(
              item,
              applyVideoWeight(item, Date.now() / 1000, trackIds.size),
            );
          }
          state.items[bvid] = {
            videoWeight: item.videoWeight,
            weightMetadata: item.weightMetadata,
            parts:
              data.pages?.map((p) => ({ part: p.part, page: p.page })) || [],
          };
          delete state.failures[bvid];
          processed++;
          batch.add(bvid);
        } catch (error) {
          state.failures[bvid] = {
            message: (error as Error).message,
            attempts: (state.failures[bvid]?.attempts || 0) + 1,
          };
          await sleep(2000 * (pass + 1));
        }
        if (batch.size >= 100) await applyBatch();
        persist();
        if (processed % 100 === 0)
          console.log(
            JSON.stringify({
              processed,
              total,
              failed: Object.keys(state.failures).length,
            }),
          );
        await sleep(250);
      }
      await applyBatch();
      persist();
      if (!Object.keys(state.failures).length) break;
      await sleep(10000);
    }
    state.status = Object.keys(state.failures).length ? "partial" : "complete";
    state.finishedAt = new Date().toISOString();
    persist();
    console.log(
      JSON.stringify({
        status: state.status,
        processed,
        total,
        failures: state.failures,
      }),
    );
  } catch (error) {
    state.status = "failed";
    state.error = (error as Error).message;
    persist();
    throw error;
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
