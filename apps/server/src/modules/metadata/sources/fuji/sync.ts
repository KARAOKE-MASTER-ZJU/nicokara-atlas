import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  atomicJson,
  readJson,
} from "@/modules/metadata/collection/snapshot-files.js";
import { FujiClient, sourceTaxonomy } from "./client.js";
import { writeSelection } from "./catalog.js";
import { labels, planDirectory } from "./directory.js";
import { resolveCredits } from "./credits.js";
import type {
  DirectoryRow,
  Evidence,
  FujiId,
  Overrides,
  SelectedSong,
} from "./types.js";

/**
 * 读取本地熔断标记（STOP.json）、人工覆盖、历史补充证据及增量基线并校验基线合法性
 * @param out Fuji 输出目录
 * @param mode 同步模式（incremental / full）
 * @param offline 是否离线模式
 * @returns 覆盖配置、补充证据映射与增量基线映射
 */
async function readInputs(out: string, mode: string, offline: boolean) {
  const read = async <T>(file: string): Promise<T> =>
    JSON.parse(await readFile(join(out, file), "utf8"));
  // 若存在上次反爬熔断写出的 STOP.json，联网模式下禁止直接继续抓取
  const stop = await read("STOP.json").catch(() => null);
  if (stop && !offline)
    throw Error(
      "Access previously stopped; inspect STOP.json before explicitly retrying",
    );
  const overrides: Overrides = await read<Overrides>(
    "song-overrides.json",
  ).catch(() => ({ excludedSongIds: [], unitAssociations: {} }));
  const supplemental = await read<{
    songs: { songId: FujiId; evidence?: Evidence[] }[];
  }>("supplemental-members.json").catch(() => ({ songs: [] }));
  // 增量模式下校验上次 selected-songs.json 基线完整有效
  const previous =
    mode === "incremental"
      ? await readJson<SelectedSong[]>(join(out, "selected-songs.json"), [])
      : [];
  if (
    !Array.isArray(previous) ||
    previous.some(
      (song) =>
        !song.songId ||
        !song.title ||
        !Object.hasOwn(labels, song.musicType) ||
        !song.credits?.length,
    )
  )
    throw Error("Invalid Fuji incremental baseline");
  return {
    overrides,
    supplemental: new Map(supplemental.songs.map((s) => [String(s.songId), s])),
    previous: new Map(previous.map((s) => [String(s.songId), s])),
  };
}

/**
 * 逐首比对最新目录与增量基线：歌名和分类未变时复用已有署名，否则重新拉取歌曲详情并解析演唱证据
 * @param client Fuji API 客户端
 * @param directory 规划后的待采集目录
 * @param inputs 本地覆盖、补充证据及基线映射
 * @param full 是否全量强制刷新
 * @returns 选中歌曲、缺署名待复核项、采集失败项、网页统计与基线复用数
 */
async function collectSongs(
  client: FujiClient,
  directory: DirectoryRow[],
  inputs: Awaited<ReturnType<typeof readInputs>>,
  full: boolean,
) {
  const songs: SelectedSong[] = [];
  const pending: { songId: FujiId; title: string; reason: string }[] = [];
  const failures: { songId: FujiId; error: string }[] = [];
  const pages = { pageCalls: 0, pageHits: 0 };
  let reused = 0;
  for (const [index, row] of directory.entries()) {
    try {
      const id = String(row.song_id);
      const prior = inputs.previous.get(id);
      // 歌名和系列未变时仅刷新 sourceUrl 并复用已核对署名；改名或改分类则重新查询详情与证据
      if (
        prior &&
        prior.title === row.name &&
        prior.musicType === row.music_type
      ) {
        songs.push({ ...prior, sourceUrl: row.link });
        reused++;
        continue;
      }
      const detail = await client.get("music", row.song_id, {
        refresh: full || Boolean(prior),
      });
      if (!detail) throw Error("Missing song cache");
      const credits = await resolveCredits(
        client,
        row,
        detail,
        inputs.overrides,
        inputs.supplemental,
        pages,
      );
      // 成员和组合均为空时进入待人工复核清单，不强行入库
      if (!credits.credits.length) {
        pending.push({
          songId: row.song_id,
          title: row.name,
          reason: "来源成员和组合均为空",
        });
        continue;
      }
      songs.push({
        songId: id,
        title: row.name,
        musicType: row.music_type,
        series: labels[row.music_type],
        sourceUrl: row.link,
        ...credits,
        collectedAt: detail.collectedAt,
      });
    } catch (error) {
      failures.push({ songId: row.song_id, error: (error as Error).message });
      if (client.blocked) break;
    }
    if ((index + 1) % 100 === 0)
      console.log(
        `fuji: ${index + 1}/${directory.length}, HTTP ${JSON.stringify(client.stats.calls)}`,
      );
  }
  return { songs, pending, failures, pages, reused };
}

function collectionReport(
  started: number,
  mode: string,
  listing: DirectoryRow[],
  plan: ReturnType<typeof planDirectory>,
  result: Awaited<ReturnType<typeof collectSongs>>,
  stats: FujiClient["stats"],
) {
  const { songs, pending, failures, pages, reused } = result;
  return {
    at: new Date().toISOString(),
    elapsedSeconds: (Date.now() - started) / 1000,
    directorySongs: listing.length,
    selectedDirectory: plan.directory.length,
    retained: songs.length,
    pending: pending.length,
    excludedCover: listing.filter((s) => s.music_type === "cover").length,
    excludedRemix: listing.filter((s) => s.music_type === "remix").length,
    deletedByUser: plan.excludedIds.length,
    deduplicated: plan.merged.length,
    stats,
    ...pages,
    failures,
    status: failures.length ? "failed" : "success",
    mode,
    reusedSongDetails: reused,
    refreshedSongDetails: songs.length - reused,
    identity: { merged: plan.merged, nameCollisions: plan.nameCollisions },
  };
}

/**
 * 执行一次完整的 Fuji 元数据同步：拉取最新目录、筛选去重、解析署名、写出报告与选曲产物
 * @param options 输出目录、离线模式、同步模式（incremental / full）与请求间隔配置
 * @returns 本轮选中的歌曲列表、标准元数据目录及采集报告
 */
export async function sync({
  out = process.env.FUJI_OUT ?? "outputs/idolmaster-originals",
  offline = false,
  mode = "incremental",
  delay = Number(process.env.FUJI_DELAY_MS ?? 1000),
} = {}) {
  if (!["incremental", "full"].includes(mode))
    throw Error("Unsupported Fuji sync mode");
  out = resolve(out);
  await mkdir(join(out, "raw"), { recursive: true });
  const started = Date.now();
  // 校验输入基线、拉取全量目录并规划筛选去重清单
  const inputs = await readInputs(out, mode, offline);
  const client = new FujiClient(out, {
    delay,
    offline,
    ttl: 6 * 86400000,
    acceptTaxonomy: sourceTaxonomy,
  });
  const listing = await client.get("list", "music", { refresh: true });
  if (!listing?.data.length) throw Error("Music directory missing/empty");
  const plan = planDirectory(listing.data, inputs.overrides.excludedSongIds);
  // 逐首采集署名并写出复核清单与同步报告；存在采集失败则中止产物覆盖
  const result = await collectSongs(
    client,
    plan.directory,
    inputs,
    mode === "full",
  );
  const report = collectionReport(
    started,
    mode,
    listing.data,
    plan,
    result,
    client.stats,
  );
  await atomicJson(join(out, "song-identity-review.json"), report.identity);
  await atomicJson(join(out, "sync-report.json"), report);
  await atomicJson(join(out, "pending-review.json"), result.pending);
  await atomicJson(join(out, "sync-report-" + Date.now() + ".json"), report);
  if (result.failures.length)
    throw Error(
      `Source failures (${result.failures.length}); production unchanged`,
    );
  const catalog = await writeSelection(out, result.songs, listing.collectedAt);
  console.log(JSON.stringify(report));
  return { songs: result.songs, catalog, report };
}

/**
 * CLI 入口：支持 --offline 与 --full 参数触发 Fuji 同步
 * @param args 命令行参数
 */
export async function main(args: readonly string[]) {
  await sync({
    offline: args.includes("--offline"),
    mode: args.includes("--full") ? "full" : "incremental",
  });
}
if (import.meta.main) await main(process.argv.slice(2));
