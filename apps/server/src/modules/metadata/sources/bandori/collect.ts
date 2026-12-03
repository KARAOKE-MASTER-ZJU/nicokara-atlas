import type {
  SongEvidence,
  BandoriCollectionReport,
  CollectionFailure,
} from "./providers/evidence.js";
import { mkdir, writeFile } from "node:fs/promises";
import { HttpClient } from "@/modules/metadata/collection/http-client.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import { review } from "@/modules/metadata/catalog.js";
import { bestdoriDirectory, collectBestdori } from "./providers/bestdori.js";
import { moenotesIndex, collectMoenotes } from "./providers/moenotes.js";
import {
  emptyBandoriCatalog,
  creditSong,
  mergeRecords,
  type BandoriCatalog,
  type SongRecord,
} from "./catalog.js";
/**
 * 汇总本轮邦邦双源采集的数量、类型分布、失败项及各乐队版本数报告
 * @param catalog 合并后的邦邦目录
 * @param records 原始输入歌曲记录
 * @param counts 各来源抓回数量统计
 * @param failures 采集失败明细
 * @param jpOnly 是否仅采集日服
 * @returns 结构化采集报告
 */
function collectionReport(
  catalog: BandoriCatalog,
  records: SongRecord[],
  counts: BandoriCollectionReport["sourceCounts"],
  failures: CollectionFailure[],
  jpOnly: boolean,
) {
  return {
    collectedAt: new Date().toISOString(),
    region: jpOnly ? "jp" : "all",
    sourceCounts: counts,
    inputRecords: records.length,
    tracks: catalog.tracks.length,
    versions: catalog.versions.length,
    unknownSinger: catalog.tracks.filter(
      (t) => !catalog.versions.some((v) => v.trackId === t.id),
    ).length,
    types: Object.fromEntries(
      ["original", "cover", null].map((type) => [
        type ?? "unknown",
        catalog.versions.filter((v) => v.songType === type).length,
      ]),
    ),
    reviews: catalog.reviews.length,
    failures,
    groups: catalog.performers
      .filter((p) => p.kind === "group")
      .map((p) => ({
        name: p.name,
        versions: catalog.versions.filter((v) => v.performerIds.includes(p.id))
          .length,
      })),
  };
}

/**
 * CLI 入口：抓取 Bestdori 与 Moenotes 的邦邦曲目及演唱信息，合并为统一目录并写出快照与采集报告
 * @param args 命令行参数（支持 --jp-only 仅采日服、--refresh 跳过缓存刷新）
 */
export async function main(args: readonly string[]) {
  const jpOnly = args.includes("--jp-only");
  const outputRoot = process.env.BANDORI_OUTPUT_ROOT || "outputs";
  const out = outputRoot + (jpOnly ? "/bang-dream-jp" : "/bang-dream");
  await mkdir(out, { recursive: true });
  // 定时刷新传入 --refresh 时将 TTL 置 0，确保向站点核对最新目录
  const http = new HttpClient(outputRoot + "/bang-dream/cache", {
    ttl: args.includes("--refresh") ? 0 : 86400000,
  });
  const catalog = emptyBandoriCatalog();
  const records: SongRecord[] = [];
  const failures: CollectionFailure[] = [];
  const counts: BandoriCollectionReport["sourceCounts"] = {};
  const record = (evidence: SongEvidence) => {
    records.push(creditSong(catalog, evidence));
  };
  // 单源或单区失败时记录故障并继续采集其余来源，供核对排查；正式入库会校验 failures 为空
  async function attempt(
    stage: string,
    url: string,
    work: () => Promise<void>,
  ) {
    try {
      await work();
    } catch (cause) {
      const error = cause as Error & { status?: number };
      failures.push({
        stage,
        url,
        status: error.status ?? null,
        reason: error.message,
        collectedAt: new Date().toISOString(),
      });
    }
  }
  // 依次抓取 Bestdori 与 Moenotes，再执行跨库归并并写出目录与报告
  await attempt("bestdori", bestdoriDirectory, () =>
    collectBestdori(http, out, jpOnly, counts, record),
  );
  await attempt("moenotes-index", moenotesIndex, () =>
    collectMoenotes(http, jpOnly, {
      counts,
      record,
      attempt,
      unknownVocal: (source, characterId) =>
        review(catalog, "unknown_alternate_vocal", { source, characterId }),
    }),
  );
  mergeRecords(catalog, records);
  await atomicJson(`${out}/catalog.json`, catalog);
  await atomicJson(`${out}/records.json`, records);
  await atomicJson(`${out}/failures.json`, failures);
  const report = collectionReport(catalog, records, counts, failures, jpOnly);
  await atomicJson(`${out}/report.json`, report);
  await writeFile(
    `${out}/REPORT.md`,
    [
      "# 邦多利采集结果",
      "",
      JSON.stringify(report, null, 2),
      "",
      "计数是当前目录处理结果，不是完整率。Bestdori normal=Original、anime=Cover、tie_up=Extra。Moenotes 的 Original 分类确定原创，其余分类是体裁，不推测翻唱；同版本 Bestdori 明确 COVER 时可沿用。联动分类不当歌手。同名但不同歌手分别记录；跨库精确原文或来源别名与同一组合才能合并。歌手角色关联与组合均为实体。只读取元数据，不读取媒体或歌词。",
    ].join("\n"),
  );
  console.log(JSON.stringify({ ...report, groups: undefined }, null, 2));
}

if (import.meta.main) await main(process.argv.slice(2));
