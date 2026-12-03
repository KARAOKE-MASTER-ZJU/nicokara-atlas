import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import * as libraryRepository from "@/modules/library/repository.js";
import { validateLibrary } from "@/modules/library/model.js";
import { applyVocalResult, classifyVocal } from "./classification.js";
import type { VocalItem, VocalJob, VocalResult } from "./model.js";
import * as repository from "./repository.js";

export async function finishVocalItem(
  pool: Pool,
  job: Pick<VocalJob, "id">,
  item: VocalItem,
  result: VocalResult,
  elapsedSeconds: number,
) {
  return transaction(pool, async (client) => {
    // Lock the job cursor first. A paused or advanced item must never publish a stale tag.
    const current = (await repository.lockJob(client, [job.id])).rows[0];
    if (
      current?.status !== "running" ||
      current.items[current.completed]?.videoId !== item.videoId
    )
      return;
    const row = await libraryRepository.requireLockedLibrary(client);
    const data = structuredClone(row.data);
    const outcome = result.error
      ? "failed"
      : applyVocalResult(data, item, result).outcome;
    if (["labeled", "review"].includes(outcome)) {
      validateLibrary(data);
      const version = await libraryRepository.replaceLockedLibrary(
        client,
        row,
        data,
      );
      await recordActivity(client, current.actor, "vocal.label", {
        jobId: job.id,
        videoId: item.videoId,
        label: classifyVocal(result.mean, result.coverage),
        mean: result.mean,
        coverage: result.coverage,
        version,
      });
    }
    await repository.finishItem(client, [
      job.id,
      Number(outcome === "labeled"),
      Number(outcome === "review"),
      Number(outcome === "failed"),
      Number(outcome === "skipped"),
      elapsedSeconds,
      JSON.stringify([
        {
          videoId: item.videoId,
          outcome,
          mean: result.mean,
          coverage: result.coverage,
          error: result.error || null,
        },
      ]),
    ]);
  });
}
