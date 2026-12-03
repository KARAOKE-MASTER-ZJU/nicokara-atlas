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

// Our Notes separates Original from the named non-original music categories.
// This inclusion policy is explicit user scope; it does not rewrite source songType.
export function isBandoriCover(track: MetadataTrack) {
  if (track.typeConflict) return false;
  if (track.songType === "cover") return true;
  if (track.songType !== null) return false;
  const sources = track.sources || [track.source];
  const categories = track.sourceType?.split(",") ?? [];
  // These named genres and tie-ups were explicitly accepted for the cover library;
  // they remain genres, not an inferred song type in the source catalog.
  return (
    (sources.some((ref) => ref.source === "bestdori") &&
      categories.includes("tie_up")) ||
    (sources.some((ref) => ref.source === "moenotes") &&
      categories.some((value) =>
        ["バーチャル", "J-POP", "アニメ", "ゲーム"].includes(value),
      ))
  );
}

// Reviewed work identities. A title alone must never create a source association.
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
function matchCover(source: MetadataTrack, state: CoverImport) {
  const { data, catalog, report, reviews } = state;
  let target = confirmedTarget(source, findSourceTrack(data, source.id), state);
  if (!target) {
    // A title is a collision warning, not proof that two works are identical.
    // Keep source IDs already linked by a human; defer all unlinked exact matches.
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
  // A source performance identifies the cover, but it is not evidence of the work's original singer.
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

export async function importBandoriCoversLibrary(
  pool: Pool,
  full: MetadataCatalog,
  originalCredits: OriginalCreditSource = { records: [], failures: [] },
) {
  return transaction(pool, async (client) => {
    const current = await libraryRepository.lockLibrary(client);
    if (!current) throw new Error("Missing main library");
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
