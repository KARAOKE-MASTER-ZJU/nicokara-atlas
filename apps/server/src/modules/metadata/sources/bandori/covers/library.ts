import type { Pool } from "pg";
import type {
  LibraryData,
  LibraryTag,
  LibraryTrack,
} from "@/modules/library/model.js";
import type {
  MetadataCatalog,
  MetadataTrack,
  MetadataVersion,
} from "@/modules/metadata/catalog.js";
import type { OriginalCreditSource } from "@/modules/metadata/sources/bandori/providers/moegirl.js";
import * as libraryRepository from "@/modules/library/repository.js";
import * as repository from "@/modules/metadata/storage/repository.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import { excludeTaggedBandoriTracks } from "@/modules/metadata/sources/bandori/originals/titles.js";
import { createHash } from "node:crypto";
import { transaction } from "@/infra/db/database.js";
import { validateLibrary } from "@/modules/library/model.js";
import { enforceRecordingStatus } from "@/modules/library/tags.js";
import {
  append as appendImportedTrack,
  sourceTrack as findSourceTrack,
} from "@atlas/shared/rules/import-review";
import { applyAutomaticBandoriOriginalCredits } from "./original-credits.js";
import { applyBandoriCoverPerformers } from "./performers.js";

/**
 * 按本库口径判定邦邦曲目是否应收录至翻唱区（包含显式 cover，以及 Bestdori tie_up 与 Moenotes 指定曲风分类；不改写来源原始分类）
 * @param track 邦邦元数据曲目
 * @returns 是否归入邦多利翻唱区
 */
export function isBandoriCover(track: MetadataTrack) {
  if (track.typeConflict) return false;
  if (track.songType === "cover") return true;
  if (track.songType !== null) return false;
  const sources = track.sources || [track.source];
  const categories = track.sourceType?.split(",") ?? [];
  // 业务约定：Bestdori 的 tie_up 与 Moenotes 的四类非原创曲风（バーチャル/J-POP/アニメ/ゲーム）收进翻唱区
  return (
    (sources.some((ref) => ref.source === "bestdori") &&
      categories.includes("tie_up")) ||
    (sources.some((ref) => ref.source === "moenotes") &&
      categories.some((value) =>
        ["バーチャル", "J-POP", "アニメ", "ゲーム"].includes(value),
      ))
  );
}

// 人工核实的 Bestdori 联动曲（tie_up）到库内已有作品的精确映射（仅靠同名不可关联）
const confirmedTieUps = new Map([
  [
    "bestdori:music:450",
    {
      title: "スカイクラッドの観測者",
      targetId: "LOCAL-1791524761131-3808",
      credit: "Roselia×いとうかなこ",
    },
  ],
  [
    "bestdori:music:462",
    {
      title: "シル・ヴ・プレジデント",
      targetId: "bandori:music:e25dab2f541aab17fdea7912e269effe",
      credit: "ハロー、ハッピーワールド！×P丸様。",
    },
  ],
]);

/**
 * 清理同时挂有「邦多利翻唱」与「BanG Dream!」企划标签的曲目，移除重复的企划标签
 * @param data 曲库数据（原地修改）
 * @returns 被调整标签的曲目数量
 */
export function applyBandoriCoverLabels(data: LibraryData) {
  const coverIds = new Set(
    data.tags
      .filter(
        (t) =>
          t.id === "bandori-cover" ||
          (t.name === "邦多利翻唱" && t.scope === "track"),
      )
      .map((t) => t.id),
  );
  const projectIds = new Set(
    data.tags
      .filter(
        (t) =>
          t.id === "metadata-project:bang-dream" ||
          (t.name === "BanG Dream!" && t.scope === "track"),
      )
      .map((t) => t.id),
  );
  let changed = 0;
  for (const track of data.tracks)
    if (
      track.tagIds.some((id) => coverIds.has(id)) &&
      track.tagIds.some((id) => projectIds.has(id))
    ) {
      track.tagIds = track.tagIds.filter((id) => !projectIds.has(id));
      changed++;
    }
  return changed;
}

type CoverReview = {
  id: string;
  reason: string;
  evidence: Record<string, unknown>;
};
type ConfirmedVersion = { versionId: string; credit: string };
interface CoverCounts {
  sourceCovers: number;
  excluded: number;
  addedTracks: number;
  addedVersions: number;
  existingVersions: number;
  matchedTracks: number;
  skippedTitleMatches: number;
  linkedKnownWorks: number;
  reclassifiedTracks?: number;
}
interface CoverImport {
  data: LibraryData;
  catalog: MetadataCatalog;
  report: CoverCounts;
  reviews: CoverReview[];
  targets: Map<string, LibraryTrack>;
  confirmedVersions: Map<string, ConfirmedVersion>;
}
function ensureTag(
  data: LibraryData,
  id: string,
  name: string,
  category: string,
  scope: LibraryTag["scope"],
) {
  const old = data.tags.find((t) => t.name === name && t.scope === scope);
  if (old) return old.id;
  if (data.tags.some((t) => t.id === id))
    throw new Error(`Tag ID collision: ${id}`);
  data.tags.push({
    id,
    name,
    category,
    scope,
    aliases: [],
    status: "active",
  });
  return id;
}

/**
 * 将历史占位标签 bandori-cover-singer-pending 统一迁移到 performer-unadded（「未添加」）
 * @param data 曲库数据（原地修改）
 */
function migratePendingTag(data: LibraryData) {
  const legacy = data.tags.find((t) => t.id === "bandori-cover-singer-pending");
  if (legacy) {
    const replacement = data.tags.find((t) => t.id === "performer-unadded");
    for (const item of [...data.tracks, ...data.versions, ...data.videos])
      item.tagIds = [
        ...new Set(
          item.tagIds.map((id) =>
            id === legacy.id ? "performer-unadded" : id,
          ),
        ),
      ];
    if (replacement) data.tags = data.tags.filter((t) => t !== legacy);
    else
      Object.assign(legacy, {
        id: "performer-unadded",
        name: "未添加",
        category: "performer",
        scope: "songVersion",
      });
  }
}

/**
 * 核验人工确认的 tie_up 联动映射：校验标题、分类与翻唱署名一致后将其挂入已有目标曲目
 * @param source 待匹配的来源曲目
 * @param target 通过来源 ID 找到的已有曲目（可能为空）
 * @param state 翻唱导入上下文
 * @returns 最终目标曲目
 */
function confirmedTarget(
  source: MetadataTrack,
  target: LibraryTrack | null | undefined,
  state: CoverImport,
) {
  const proof = (source.sources || [source.source])
    .map((ref) => confirmedTieUps.get(ref.id))
    .find(Boolean);
  if (
    !proof ||
    source.title !== proof.title ||
    !source.sourceType?.split(",").includes("tie_up")
  )
    return target;
  const { catalog, data } = state;
  const versions = catalog.versions.filter(
    (version) =>
      version.trackId === source.id &&
      version.performerIds
        .map((id) => catalog.performers.find((p) => p.id === id)?.name)
        .join("×") === proof.credit,
  );
  const known = data.tracks.find(
    (track) => track.id === proof.targetId && track.title === proof.title,
  );
  if (!known || versions.length !== 1) return target;
  if (target && target.id !== known.id)
    throw Error("Reviewed tie-up source is linked to a different work");
  if (!target) {
    known.additionalIds = [
      ...new Set([...(known.additionalIds || []), source.id]),
    ];
    state.report.linkedKnownWorks++;
  }
  state.confirmedVersions.set(source.id, {
    versionId: versions[0].id,
    credit: proof.credit,
  });
  return known;
}

/**
 * 为单首翻唱曲定位曲库目标曲目：优先匹配已有来源 ID 或人工确认联动，仅同名碰撞时进入待复核队列
 * @param source 翻唱元数据曲目
 * @param state 翻唱导入上下文
 */
function matchCover(source: MetadataTrack, state: CoverImport) {
  const { data, catalog, report, reviews } = state;
  let target = confirmedTarget(source, findSourceTrack(data, source.id), state);
  if (!target) {
    // 仅标题重合不足以判同曲：命中已有同名曲目时跳过自动入库并登记复核，防止误挂
    const candidates = data.tracks.filter((t) => t.title === source.title);
    if (candidates.length) {
      const evidence = {
        sourceTrackId: source.id,
        title: source.title,
        candidateIds: candidates.map((t) => t.id),
        sources: source.sources || [],
        versions: catalog.versions.filter((v) => v.trackId === source.id),
      };
      const id =
        "bandori-cover-title:" +
        createHash("sha256").update(source.id).digest("hex");
      reviews.push({
        id,
        reason:
          "翻唱同名待复核：确认作品及原唱后复用已有歌曲，或明确为不同作品再录入",
        evidence,
      });
      report.skippedTitleMatches++;
      return;
    }
    target = appendImportedTrack(data, {
      id: source.id,
      title: source.title,
      aliases: source.aliases || [],
      note: "",
      tagIds: [],
    });
    report.addedTracks++;
  } else report.matchedTracks++;
  state.targets.set(source.id, target);
}

/**
 * 为已匹配的翻唱曲目挂上「邦多利翻唱」标签，并在尚无版本时创建带「未添加」原唱占位的版本
 * @param source 翻唱元数据版本
 * @param track 曲库目标曲目
 * @param state 翻唱导入上下文
 */
function attachVersion(
  source: MetadataVersion,
  track: LibraryTrack,
  state: CoverImport,
) {
  const { data, report, confirmedVersions } = state;
  const special = ensureTag(
    data,
    "bandori-cover",
    "邦多利翻唱",
    "特殊",
    "track",
  );
  track.tagIds = [...new Set([...track.tagIds, special])];
  if (data.versions.some((v) => v.id === source.id)) {
    report.existingVersions++;
    return;
  }
  // 已有对应原唱/联动版本时不重复创建占位版本
  const confirmation = confirmedVersions.get(source.trackId);
  if (confirmation?.versionId === source.id) {
    if (
      data.versions.some(
        (v) => v.trackId === track.id && v.displayName === confirmation.credit,
      )
    ) {
      report.existingVersions++;
      return;
    }
  } else if (data.versions.some((v) => v.trackId === track.id)) {
    report.existingVersions++;
    return;
  }
  // 翻唱阵容不等于原唱：缺失原唱时先用 performer-unadded 占位，后续由原唱补全步骤回填
  const pending = ensureTag(
    data,
    "performer-unadded",
    "未添加",
    "performer",
    "songVersion",
  );
  data.versions.push({
    id: source.id,
    trackId: track.id,
    displayName: "",
    note: "",
    tagIds: [pending],
  });
  report.addedVersions++;
}

/**
 * 在内存中将全量邦邦目录里的翻唱曲目与占位版本保守追加到曲库
 * @param current 当前曲库快照
 * @param full 全量日服邦邦目录
 * @returns 合并后的曲库副本、统计报告与同名待复核列表
 */
export function appendBandoriCovers(
  current: LibraryData,
  full: MetadataCatalog,
) {
  const { catalog, excluded } = excludeTaggedBandoriTracks(full);
  const covers = catalog.tracks.filter(isBandoriCover);
  const excludedIds = new Set(excluded.map((item) => item.trackId));
  const data = structuredClone(current);
  const report: CoverCounts = {
    sourceCovers: covers.length,
    excluded: full.tracks.filter(
      (track) => excludedIds.has(track.id) && isBandoriCover(track),
    ).length,
    addedTracks: 0,
    addedVersions: 0,
    existingVersions: 0,
    matchedTracks: 0,
    skippedTitleMatches: 0,
    linkedKnownWorks: 0,
  };
  const state: CoverImport = {
    data,
    catalog,
    report,
    reviews: [],
    targets: new Map(),
    confirmedVersions: new Map(),
  };
  migratePendingTag(data);
  for (const track of covers) matchCover(track, state);
  for (const version of catalog.versions) {
    const track = state.targets.get(version.trackId);
    if (track) attachVersion(version, track, state);
  }
  report.reclassifiedTracks = applyBandoriCoverLabels(data);
  return { library: data, report, reviews: state.reviews };
}

/**
 * 在数据库事务中加锁导入邦邦翻唱曲：依次追加翻唱曲目、回填萌娘百科原唱、挂载翻唱乐队标签并入队检索
 * @param pool PostgreSQL 连接池
 * @param full 全量日服邦邦目录
 * @param originalCredits 萌娘百科抓取的原唱署名结果
 * @returns 含新增/匹配统计、原唱与翻唱署名结果及资源检索入队详情的报告
 */
export async function importBandoriCoversLibrary(
  pool: Pool,
  full: MetadataCatalog,
  originalCredits: OriginalCreditSource = { records: [], failures: [] },
) {
  return transaction(pool, async (client) => {
    const current = await libraryRepository.lockLibrary(client);
    if (!current) throw new Error("Missing main library");
    // 依次执行翻唱曲追加、自动原唱署名回填、翻唱乐队标签挂载与收录状态重算
    const result = appendBandoriCovers(current.data, full);
    const originalCreditImport = applyAutomaticBandoriOriginalCredits(
      result.library,
      full,
      originalCredits,
    );
    const coverPerformerImport = applyBandoriCoverPerformers(
      result.library,
      full,
    );
    enforceRecordingStatus(result.library);
    const data = validateLibrary(result.library);
    const changed = JSON.stringify(data) !== JSON.stringify(current.data);
    // 写入同名待复核记录；曲库有变更时写回主库并触发资源检索入队
    for (const review of result.reviews)
      await repository.saveBandoriReview(client, [
        review.id,
        review.reason,
        review.evidence,
      ]);
    if (changed) {
      await libraryRepository.replaceLockedLibrary(client, current, data);
    }
    return {
      ...result.report,
      changed,
      reviews: result.reviews,
      originalCreditImport,
      coverPerformerImport,
      resourceSearch: await queueImportedSongs(client, current.data, data),
    };
  });
}
