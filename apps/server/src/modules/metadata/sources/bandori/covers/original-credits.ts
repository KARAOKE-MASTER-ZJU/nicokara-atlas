import type {
  OriginalCredit,
  OriginalCreditSource,
} from "@/modules/metadata/sources/bandori/providers/moegirl.js";
import type {
  LibraryData,
  LibraryTag,
  LibraryTrack,
  LibraryVersion,
} from "@/modules/library/model.js";
import type {
  MetadataCatalog,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { sourceTrack as findSourceTrack } from "@atlas/shared/rules/import-review";

const key = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
const unknown = new Set([
  "未添加",
  "未标注",
  "未知",
  "待确认演唱者",
  "不明",
  "待补充",
  "不详",
  "未知原唱",
]);
const performer = (tag: LibraryTag | undefined): tag is LibraryTag =>
  !!tag &&
  !tag.mergedInto &&
  tag.scope === "songVersion" &&
  (tag.id.startsWith("performer-") ||
    ["performer", "歌手/乐队"].includes(tag.category!) ||
    tag.sidebarGroup === "歌手/乐队");
const missing = (data: LibraryData, version: LibraryVersion) =>
  !version.originalArtistSource &&
  (!version.displayName?.trim() || unknown.has(version.displayName.trim())) &&
  !version.tagIds.some((id) => {
    const tag = data.tags.find((t) => t.id === id);
    return performer(tag) && !unknown.has(tag.name);
  });
const cover = (data: LibraryData, track: LibraryTrack) =>
  track.tagIds.some(
    (id) =>
      id === "bandori-cover" ||
      data.tags.some(
        (t) => t.id === id && t.name === "邦多利翻唱" && t.scope === "track",
      ),
  );
const titleKey = (value: string) =>
  key(value)
    .replace(/\s+/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/[〜～]/g, "~");
const reviewed = JSON.parse(
  readFileSync(resolveRuntimePaths().metadataCredits, "utf8"),
) as { entries: { sourceCredit: string; artistNames: string[] }[] };
const creditKey = (value: string) => key(value).replace(/\s+/g, "");
const reviewedNames = new Map(
  reviewed.entries.map((entry) => [
    creditKey(entry.sourceCredit),
    entry.artistNames,
  ]),
);

function artistNames(credit: string) {
  if (unknown.has(credit.trim()) || /^[?？\-—–]+$/.test(credit.trim()))
    return null;
  const known = reviewedNames.get(creditKey(credit));
  if (known) return known;
  // Slashes/rosters/CV composites need review; do not manufacture joint credits.
  if (/[/()（）]|和(?=[A-Za-zぁ-ヿ])|的|·连/.test(credit)) return null;
  const names = [...new Set(credit.split("、").map((name) => name.trim()))];
  return names.length && names.every((name) => name && !unknown.has(name))
    ? names
    : null;
}

function originalCreditEvidence(
  sourceTrack: MetadataTrack,
  track: LibraryTrack,
  source: OriginalCreditSource,
) {
  const bestdoriIds = (sourceTrack.sources || [sourceTrack.source])
    .filter(Boolean)
    .map((s) => s.id?.match(/^bestdori:music:(\d+)$/)?.[1])
    .filter(Boolean);
  const identified = source.records.filter(
    (r) => r.sourceSongId && bestdoriIds.includes(r.sourceSongId),
  );
  const titles = new Set(
    [
      sourceTrack.title,
      ...(sourceTrack.aliases || []),
      track.title,
      ...(track.aliases || []),
    ].map(titleKey),
  );
  if (identified.some((r) => !titles.has(titleKey(r.sourceTitle)))) {
    return { reason: "来源 ID 与曲名不一致" } as const;
  }
  const candidates = source.records.filter(
    (r) =>
      titles.has(titleKey(r.sourceTitle)) &&
      (!r.sourceSongId ||
        !bestdoriIds.length ||
        bestdoriIds.includes(r.sourceSongId)),
  );
  const grouped = new Map<string, OriginalCredit & { artistNames: string[] }>();
  let ambiguous = false;
  for (const row of candidates) {
    const names = artistNames(row.sourceCredit);
    if (!names?.length) {
      ambiguous = true;
      continue;
    }
    grouped.set(JSON.stringify(names.map(key).sort()), {
      ...row,
      artistNames: names,
    });
  }
  if (ambiguous || grouped.size !== 1) {
    return {
      reason:
        ambiguous || grouped.size > 1
          ? "原唱信息有歧义，保留未添加"
          : "未匹配到原唱，保留未添加",
    } as const;
  }
  return { evidence: [...grouped.values()][0] } as const;
}
export function applyAutomaticBandoriOriginalCredits(
  data: LibraryData,
  full: MetadataCatalog,
  source: OriginalCreditSource,
) {
  const manifest = { entries: [] as CreditEntry[] };
  const unmatched = [];
  const seen = new Set<string>();
  for (const sourceTrack of full.tracks) {
    const track = findSourceTrack(data, sourceTrack.id);
    if (!track || !cover(data, track) || seen.has(track.id)) continue;
    seen.add(track.id);
    const targets = data.versions.filter(
      (v) => v.trackId === track.id && missing(data, v),
    );
    if (!targets.length) continue;
    const match = originalCreditEvidence(sourceTrack, track, source);
    if (match.reason) {
      unmatched.push({ title: track.title, reason: match.reason });
      continue;
    }
    const evidence = match.evidence;
    for (const version of targets)
      manifest.entries.push({
        trackId: track.id,
        versionId: version.id,
        title: track.title,
        ...evidence,
      });
  }
  return {
    ...applyBandoriOriginalCredits(data, manifest, source.collectedAt),
    unmatched,
    sourceFailures: source.failures || [],
    sourceRecords: source.records.length,
  };
}

function originalTagId(
  data: LibraryData,
  name: string,
  matching: LibraryTag[],
  report: { createdTags: number },
) {
  if (matching.length) return matching[0].id;
  const id =
    "performer-moegirl:" +
    createHash("sha256").update(key(name)).digest("hex").slice(0, 24);
  if (data.tags.some((t) => t.id === id))
    throw Error("Original-credit tag ID collision");
  data.tags.push({
    id,
    name,
    scope: "songVersion",
    category: "歌手/乐队",
    sidebarScope: "song",
    sidebarGroup: "歌手/乐队",
    aliases: [],
  });
  report.createdTags++;
  return id;
}
function fillOriginalCredit(
  data: LibraryData,
  version: LibraryVersion,
  entry: CreditEntry,
  ids: string[],
  at: string,
) {
  version.tagIds = [
    ...new Set([
      ...version.tagIds.filter((id) => {
        const tag = data.tags.find((t) => t.id === id);
        return (
          id !== "performer-unadded" &&
          !(performer(tag) && unknown.has(tag.name))
        );
      }),
      ...ids,
    ]),
  ];
  version.displayName = ids
    .map((id) => data.tags.find((t) => t.id === id)!.name)
    .join("、");
  version.originalArtistSource = {
    provider: "moegirl",
    selectedAt: at,
    artists: ids.map((id) => ({
      id,
      name: data.tags.find((t) => t.id === id)!.name,
    })),
    evidence: [
      {
        type: "original-credit",
        url: entry.sourceUrl,
        title: entry.title,
        sourceTitle: entry.sourceTitle,
        sourceCredit: entry.sourceCredit,
      },
    ],
  };
}
// The manifest is reviewed against explicit 原唱 cells, never collaboration credits.
// Apply only to the observed source identity and a still-empty version.
export function applyBandoriOriginalCredits(
  data: LibraryData,
  manifest: { entries: CreditEntry[] },
  at = new Date().toISOString(),
) {
  const report = {
    updated: [] as { title: string; versionId: string; artist: string }[],
    skipped: [] as { title: string; reason: string }[],
    createdTags: 0,
  };
  for (const entry of manifest.entries) {
    const track = data.tracks.find((t) => t.id === entry.trackId);
    const version = data.versions.find(
      (v) => v.id === entry.versionId && v.trackId === entry.trackId,
    );
    if (
      !track ||
      track.title !== entry.title ||
      !cover(data, track) ||
      !version
    ) {
      report.skipped.push({
        title: entry.title,
        reason: "歌曲、版本或翻唱标签已变化",
      });
      continue;
    }
    if (!missing(data, version)) {
      report.skipped.push({
        title: entry.title,
        reason: "已有歌手信息或来源证据，保留现有填写",
      });
      continue;
    }
    if (
      !entry.artistNames?.length ||
      entry.artistNames.some((n) => !n.trim() || unknown.has(n)) ||
      !entry.sourceCredit ||
      !entry.sourceUrl.startsWith("https://zh.moegirl.org.cn/")
    )
      throw Error("Invalid reviewed original-credit evidence");
    const matches = entry.artistNames.map((name) =>
      data.tags.filter(
        (t) =>
          performer(t) &&
          !unknown.has(t.name) &&
          [t.name, ...(t.aliases || [])].some((n) => key(n) === key(name)),
      ),
    );
    if (matches.some((tags) => tags.length > 1)) {
      report.skipped.push({
        title: entry.title,
        reason: "原唱名称对应多个已有标签，待核对",
      });
      continue;
    }
    const ids = entry.artistNames.map((name, index) =>
      originalTagId(data, name, matches[index], report),
    );
    fillOriginalCredit(data, version, entry, ids, at);
    report.updated.push({
      title: track.title,
      versionId: version.id,
      artist: version.displayName,
    });
  }
  return report;
}

export interface CreditEntry extends OriginalCredit {
  trackId: string;
  versionId: string;
  title: string;
  artistNames: string[];
}
