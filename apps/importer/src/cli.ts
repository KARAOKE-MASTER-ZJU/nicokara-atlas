import { writeFile } from "node:fs/promises";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { createAtlas } from "./atlas.ts";
import { createHttp } from "./http.ts";
import { collectors, findCollector } from "./sources/index.ts";
import { runWorker } from "./worker.ts";

const usage = `用法：
  node apps/importer/src/cli.ts worker
      常驻运行：心跳、领任务、采集、交目录（环境变量 ATLAS_URL、ATLAS_API_KEY、IMPORTER_CACHE）
  node apps/importer/src/cli.ts run <企划> [--dry-run] [--full] [--out 文件]
      手动采集一次。设置了 ATLAS_URL 时只读本站还没有的新歌，--full 全部重读；
      --dry-run 只打印结果、不交给本站；--out 把目录写成 JSON 文件
企划：${collectors.map((c) => c.source).join("、")}`;

// 外部页面的本地缓存目录（IMPORTER_CACHE，默认 .cache/importer）；
// IMPORTER_CONCURRENCY / IMPORTER_INTERVAL_MS 调请求节奏（默认串行、间隔 1.5 秒）
const http = () =>
  createHttp({
    cacheDir: process.env.IMPORTER_CACHE || ".cache/importer",
    concurrency: Number(process.env.IMPORTER_CONCURRENCY) || 1,
    interval: Number(process.env.IMPORTER_INTERVAL_MS ?? 1500),
  });

function atlasFromEnv() {
  const url = process.env.ATLAS_URL;
  const key = process.env.ATLAS_API_KEY;
  if (!url || !key) throw new Error("请设置 ATLAS_URL 与 ATLAS_API_KEY");
  return createAtlas({ url, key });
}

async function main(args: string[]) {
  // 跨地域连接可能超过默认的 250 毫秒，给每个候选地址留出 2 秒。
  setDefaultAutoSelectFamilyAttemptTimeout(2_000);
  const [command, source] = args;
  if (command === "worker") {
    const stop = new AbortController();
    for (const name of ["SIGINT", "SIGTERM"] as const)
      process.once(name, () => stop.abort());
    await runWorker({
      atlas: atlasFromEnv(),
      collectors,
      http: http(),
      signal: stop.signal,
    });
    return;
  }
  if (command === "run" && source) {
    const collector = findCollector(source);
    if (!collector) throw new Error("没有这个企划：" + source + "\n\n" + usage);
    // 设置了本站地址时只读新歌；--full 全部重读
    const atlas =
      process.env.ATLAS_URL && process.env.ATLAS_API_KEY
        ? atlasFromEnv()
        : null;
    const catalog = await collector.collect(
      http(),
      ({ done, total }) =>
        process.stderr.write(`\r${collector.name}：${done}/${total}`),
      atlas && !args.includes("--full") ? { known: atlas.known } : {},
    );
    process.stderr.write("\n");
    const out = args[args.indexOf("--out") + 1];
    if (args.includes("--out") && out)
      await writeFile(out, JSON.stringify(catalog, null, 2) + "\n");
    console.log(
      `${collector.name}：${catalog.songs.length} 首，需要人看 ${catalog.reviews.length} 条，失败 ${catalog.failures.length} 处`,
    );
    for (const review of catalog.reviews.slice(0, 20))
      console.log(
        `  [${review.kind}] ${review.title ?? ""} ${review.detail ?? ""}`,
      );
    if (args.includes("--dry-run")) return;
    const summary = await (atlas ?? atlasFromEnv()).submitCatalog(catalog);
    console.log(
      `已交给本站：新歌 ${summary?.newSongs} 首，状态 ${summary?.status}`,
    );
    return;
  }
  console.log(usage);
  if (command) process.exitCode = 1;
}

main(process.argv.slice(2)).catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
