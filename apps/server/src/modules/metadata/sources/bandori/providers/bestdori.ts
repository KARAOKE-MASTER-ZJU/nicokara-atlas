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

// Bestdori's public SPA also serves missing files. Accept that fallback only when both bodies agree.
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
/** 把歌曲关联的乐队整理成演唱署名。日服模式取日文名，跨区模式保留各区的名称作为别名。 */
function bandCredit(
  song: Song,
  bands: Record<string, Band>,
  collectedAt: string,
  jpOnly: boolean,
): PerformerCredit[] {
  const names = bands[song.bandId]?.bandName;
  const name = jpOnly ? names?.[0] : names?.find(Boolean);
  // 24 是联动发行的分类，不能把它当作演唱这首歌的乐队。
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
/** 读取 Bestdori 的歌曲和乐队目录，逐首把歌名、乐队与原创或翻唱分类交给 record。日服模式只收已有日文标题和日服发行日期的歌曲。 */
export async function collectBestdori(
  http: HttpClient,
  out: string,
  jpOnly: boolean,
  counts: BandoriCollectionReport["sourceCounts"],
  record: (song: SongEvidence) => void,
) {
  await loadPolicy(http, out);
  const listing = await http.request<Record<string, Song>>(bestdoriDirectory);
  const bands = await http.request<Record<string, Band>>(bandsUrl);
  if (Array.isArray(listing.data) || !listing.data["1"]?.musicTitle)
    throw new Error("Invalid Bestdori directory");
  counts.bestdoriAllRegions = Object.keys(listing.data).length;
  counts.bestdori = 0;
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
