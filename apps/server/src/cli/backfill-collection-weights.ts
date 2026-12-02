import type { LibraryVideo } from "../modules/library/model.js";
import { bilibili } from "../infra/bilibili/runtime.js";
import { createPool } from "../infra/db/database.js";
import { readLibrary } from "../modules/library/read.js";
import { saveLibraryChanges } from "../modules/library/write.js";

export async function collectionWeightChanges(
  videos: LibraryVideo[],
  load = async (bvid: string) => {
    const { status, body: result } = await bilibili.readCollection({
      url: `https://www.bilibili.com/video/${bvid}/`,
    });
    if (status !== 200 || !result.item)
      throw new Error(result.message || "合集读取失败");
    return result.item;
  },
) {
  const groups = new Map<string, LibraryVideo[]>();
  const changes = [];
  const failures = [];
  for (const video of videos) {
    if (
      !video.id.startsWith("video-collection-") ||
      Number(video.priority || 0) !== 0 ||
      video.weightMetadata
    )
      continue;
    const bvid = String(video.url).match(/\/video\/(BV[0-9A-Za-z]{10})\//)?.[1];
    if (!bvid) continue;
    if (!groups.has(bvid)) groups.set(bvid, []);
    groups.get(bvid)!.push(video);
  }
  for (const [bvid, entries] of groups) {
    try {
      const item = await load(bvid);
      const weight = Number(item.videoWeight);
      if (!Number.isFinite(weight) || weight < 0)
        throw new Error("未获取到有效权重");
      for (const video of entries)
        changes.push({
          group: "videos",
          id: video.id,
          type: "update",
          fields: [
            {
              field: "priority",
              before: Object.hasOwn(video, "priority")
                ? { value: video.priority }
                : {},
              after: { value: weight },
            },
            ...(item.weightMetadata
              ? [
                  {
                    field: "weightMetadata",
                    before: Object.hasOwn(video, "weightMetadata")
                      ? { value: video.weightMetadata }
                      : {},
                    after: { value: item.weightMetadata },
                  },
                ]
              : []),
          ],
        });
    } catch (error) {
      failures.push({ bvid, message: (error as Error).message });
    }
  }
  return { changes, failures, collections: groups.size };
}
export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const current = (await readLibrary(pool))!;
    const plan = await collectionWeightChanges(current.data.videos);
    const apply = args.includes("--apply");
    if (apply && plan.changes.length)
      await saveLibraryChanges(pool, plan.changes);
    console.log(
      JSON.stringify({
        applied: apply,
        collections: plan.collections,
        updated: plan.changes.length,
        failures: plan.failures,
        weights: plan.changes.map((change) => ({
          id: change.id,
          weight: change.fields[0].after.value,
        })),
      }),
    );
    if (plan.failures.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
