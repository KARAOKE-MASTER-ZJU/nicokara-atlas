import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import * as libraryRepository from "@/modules/library/repository.js";
import { validateLibrary } from "@/modules/library/model.js";
import { applyVocalResult, classifyVocal } from "./classification.js";
import type { VocalItem, VocalJob, VocalResult } from "./model.js";
import * as repository from "./repository.js";

/**
 * 在单一数据库事务中核对任务游标、更新曲库人声标签并记录本条处理结果
 * @param pool 数据库连接池
 * @param job 当前任务标识（含 `id`）
 * @param item 刚处理完的视频条目
 * @param result 模型推理结果或错误信息
 * @param elapsedSeconds 本条条目处理耗时（秒）
 */
export async function finishVocalItem(
  pool: Pool,
  job: Pick<VocalJob, "id">,
  item: VocalItem,
  result: VocalResult,
  elapsedSeconds: number,
) {
  return transaction(pool, async (client) => {
    const current = (await repository.lockJob(client, [job.id])).rows[0];
    // 核对任务仍处于运行中且游标仍指向本条目，防止迟到结果误改已暂停或已推进的任务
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
    // 仅在产生有效标注或待确认标记时校验并提交新版曲库快照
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
