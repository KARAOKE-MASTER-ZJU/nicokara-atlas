import type { HttpClient } from "@/modules/metadata/collection/http-client.js";
import { robotsPolicy } from "@/modules/metadata/collection/access-policy.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import {
  sourceReference,
  type SongEvidence,
  type PerformerCredit,
  type BandoriCollectionReport,
} from "./evidence.js";

const origin = "https://bestdori.com";
// Bestdori 全曲目与全乐队接口地址
export const bestdoriDirectory = origin + "/api/songs/all.7.json";
const bandsUrl = origin + "/api/bands/all.1.json";
interface Song {
  musicTitle: (string | null)[];
  publishedAt?: (string | null)[];
  bandId: number;
  tag: string;
}
interface Band {
  bandName: (string | null)[];
}

/**
 * 校验 Bestdori 的 robots.txt 策略（其 SPA 会将缺失文件回落到首页 HTML，仅当两份响应体完全一致时视为无限制）
 * @param http 采集 HTTP 客户端
 * @param out 输出目录（记录策略降级依据）
 */
async function loadPolicy(http: HttpClient, out: string) {
  const policy = await http.request(origin + "/robots.txt", {
    json: false,
    policyProbe: true,
  });
  if (!/<html|<!doctype/i.test(policy.data)) {
    http.access.policies.set(origin, robotsPolicy(policy.data));
    return;
  }
  const home = await http.request(origin + "/", {
    json: false,
    policyProbe: true,
  });
  if (policy.data !== home.data) throw new Error("Unverified robots fallback");
  http.access.policies.set(origin, robotsPolicy(""));
  await atomicJson(out + "/bestdori-policy.json", {
    reason:
      "Missing robots file is routed to the identical public SPA; no directives published",
    url: policy.url,
    collectedAt: policy.collectedAt,
  });
}

/**
 * 将 Bestdori 歌曲的 bandId 转为乐队演唱署名（排除联动占位分类 bandId=24）
 * @param song Bestdori 歌曲对象
 * @param bands 乐队字典
 * @param collectedAt 乐队字典采集时间
 * @param jpOnly 是否仅取日服主名
 * @returns 乐队署名列表（无有效乐队或为联动分类时返回空数组）
 */
function bandCredit(
  song: Song,
  bands: Record<string, Band>,
  collectedAt: string,
  jpOnly: boolean,
): PerformerCredit[] {
  const names = bands[song.bandId]?.bandName;
  const name = jpOnly ? names?.[0] : names?.find(Boolean);
  // bandId 24 表示联动分类（Collab），不作为真实演唱乐队署名
  if (!name || !names || song.bandId === 24) return [];
  return [
    {
      name,
      kind: "group",
      source: sourceReference(
        "bestdori",
        "band:" + song.bandId,
        bandsUrl,
        collectedAt,
      ),
      aliases: jpOnly
        ? [name]
        : names.filter((label): label is string => Boolean(label)),
    },
  ];
}

/**
 * 拉取 Bestdori 歌曲与乐队目录，按分类映射规则（normal=原创、anime=翻唱、tie_up 等=null）输出歌曲证据
 * @param http 采集 HTTP 客户端
 * @param out 输出目录
 * @param jpOnly 是否仅收录已有日文标题且已在日服发行的歌曲
 * @param counts 来源数量统计对象
 * @param record 接收单首歌曲证据的回调
 */
export async function collectBestdori(
  http: HttpClient,
  out: string,
  jpOnly: boolean,
  counts: BandoriCollectionReport["sourceCounts"],
  record: (song: SongEvidence) => void,
) {
  // 校验访问策略并拉取歌曲与乐队总表
  await loadPolicy(http, out);
  const listing = await http.request<Record<string, Song>>(bestdoriDirectory);
  const bands = await http.request<Record<string, Band>>(bandsUrl);
  if (Array.isArray(listing.data) || !listing.data["1"]?.musicTitle)
    throw new Error("Invalid Bestdori directory");
  counts.bestdoriAllRegions = Object.keys(listing.data).length;
  counts.bestdori = 0;
  // 遍历歌曲目录：日服模式要求同时具备日文标题与日服发行时间，tag 映射为 normal->original / anime->cover / 其余->null
  for (const [id, song] of Object.entries(listing.data)) {
    if (jpOnly && (!song.musicTitle[0] || !song.publishedAt?.[0])) continue;
    counts.bestdori++;
    const title = jpOnly ? song.musicTitle[0] : song.musicTitle.find(Boolean);
    if (!title) throw new Error("Missing title " + id);
    record({
      title,
      aliases: jpOnly
        ? []
        : [
            ...new Set(
              song.musicTitle.filter(
                (label): label is string => Boolean(label) && label !== title,
              ),
            ),
          ],
      performers: bandCredit(song, bands.data, bands.collectedAt, jpOnly),
      source: sourceReference(
        "bestdori",
        "music:" + id,
        origin + "/info/songs/" + id,
        listing.collectedAt,
      ),
      songType:
        song.tag === "normal"
          ? "original"
          : song.tag === "anime"
            ? "cover"
            : null,
      sourceType: song.tag,
      basis: "source_song_band_credit",
    });
  }
}
