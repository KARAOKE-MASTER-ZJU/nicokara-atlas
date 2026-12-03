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
// 视为“原唱未填/占位”的文案集合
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
// 判断版本是否仍处于“未填写原唱且无来源证据”的待补状态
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
// 人工审核过的复杂原唱署名拆解词典（用于处理含斜杠、括号或声优复合格式的署名）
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

/**
 * 将萌娘百科原唱栏文本解析为明确的独立歌手名数组；含未审核斜杠/括号/复合描述时返回 null 交人工处理
 * @param credit 原始「原唱」栏文本
 * @returns 解析出的原唱名称数组；有歧义或为占位值时返回 null
 */
function artistNames(credit: string) {
  if (unknown.has(credit.trim()) || /^[?？\-—–]+$/.test(credit.trim()))
    return null;
  const known = reviewedNames.get(creditKey(credit));
  if (known) return known;
  // 含斜杠、括号、名册或 CV 复合写法的署名不可盲拆，直接拒绝自动解析
  if (/[/()（）]|和(?=[A-Za-zぁ-ヿ])|的|·连/.test(credit)) return null;
  const names = [...new Set(credit.split("、").map((name) => name.trim()))];
  return names.length && names.every((name) => name && !unknown.has(name))
    ? names
    : null;
}

/**
 * 为单首邦邦翻唱曲在萌娘百科记录中匹配唯一的原唱证据（校验 Bestdori ID 与标题一致且无多义冲突）
 * @param sourceTrack 邦邦元数据曲目
 * @param track 曲库中对应的曲目
 * @param source 萌娘百科抓取的原唱记录集合
 * @returns 唯一命中的原唱证据，或跳过原因
 */
function originalCreditEvidence(
  sourceTrack: MetadataTrack,
  track: LibraryTrack,
  source: OriginalCreditSource,
) {
  // 提取 Bestdori 歌曲 ID 与所有已知标题/别名，先校验同 ID 记录未出现歌名冲突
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
  // 聚合所有标题与 ID 兼容的候选记录，仅当解析结果完全一致且唯一时采用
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

/**
 * 为曲库中尚缺原唱署名的邦邦翻唱版本自动匹配萌娘百科原唱并执行回填
 * @param data 曲库数据（原地修改）
 * @param full 全量邦邦元数据目录
 * @param source 萌娘百科原唱抓取结果
 * @returns 更新、跳过与未匹配明细统计
 */
export function applyAutomaticBandoriOriginalCredits(
  data: LibraryData,
  full: MetadataCatalog,
  source: OriginalCreditSource,
) {
  const manifest = { entries: [] as CreditEntry[] };
  const unmatched = [];
  const seen = new Set<string>();
  // 遍历翻唱曲中仍缺原唱署名的版本，组装待回填清单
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

/**
 * 将解析后的原唱标签写入版本，清除「未添加」占位标签并记录萌娘百科来源证据
 * @param data 曲库数据
 * @param version 目标版本（原地修改）
 * @param entry 审核通过的原唱清单条目
 * @param ids 原唱标签 ID 列表
 * @param at 回填时间（ISO 字符串）
 */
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

/**
 * 按审核过的原唱回填清单更新仍为空置的邦邦翻唱版本（仅作用于曲目/版本未变且无既有署名的记录）
 * @param data 曲库数据（原地修改）
 * @param manifest 待应用的原唱署名清单
 * @param at 回填时间（默认当前时间）
 * @returns 已更新、已跳过列表与新建标签数
 */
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
    // 校验目标曲目、翻唱标签与版本仍处于预期空置状态，绝不覆盖人工已填内容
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
    // 复用唯一匹配的已有演唱者标签；命中多个同名标签时跳过等待人工合并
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

// 单条待回填到曲库版本的萌娘百科原唱清单项
export interface CreditEntry extends OriginalCredit {
  trackId: string;
  versionId: string;
  title: string;
  artistNames: string[];
}
