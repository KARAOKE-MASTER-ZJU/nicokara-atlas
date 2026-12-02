import type { Pool } from "pg";
import type { LibraryData, LibraryTag } from "../library/model.js";
import type { MetadataCatalog, MetadataTrack } from "./catalog.js";
import type { OriginalCreditSource } from "./model.js";
import * as libraryRepository from "../library/task-repository.js";
import * as repository from "./repository.js";
import { saveHistorySnapshot } from "../library/history.js";
import { queueImportedSongs } from "./metadata-resource-search.js";
import { excludeTaggedBandoriTracks } from "./rules/bandori-title.js";
import { randomUUID, createHash } from "node:crypto";
import { transaction } from "../../db/database.js";
import { validateLibrary } from "../library/model.js";
import { enforceRecordingStatus } from "../library/tags.js";
import { appendImportedTrack, findSourceTrack } from "./import-review.js";
import { applyAutomaticBandoriOriginalCredits } from "./bandori-original-credits.js";
import { applyBandoriCoverPerformers } from "./bandori-cover-performers.js";

// Our Notes separates Original from the named non-original music categories.
// This inclusion policy is explicit user scope; it does not rewrite source songType.
export function isBandoriCover(track: MetadataTrack) {
  return (
    !track.typeConflict &&
    (track.songType === "cover" ||
      (track.songType === null &&
        (((track.sources || [track.source]).some(
          (s) => s.source === "bestdori",
        ) &&
          track.sourceType?.split(",").includes("tie_up")) ||
          ((track.sources || [track.source]).some(
            (s) => s.source === "moenotes",
          ) &&
            track.sourceType
              ?.split(",")
              .some((n) =>
                ["バーチャル", "J-POP", "アニメ", "ゲーム"].includes(n),
              )))))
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

export function appendBandoriCovers(
  current: LibraryData,
  full: MetadataCatalog,
) {
  const { catalog, excluded } = excludeTaggedBandoriTracks(full);
  const covers = catalog.tracks.filter(isBandoriCover);
  const data = structuredClone(current),
    mapping = new Map<string, string>(),
    reviews: {
      id: string;
      reason: string;
      evidence: Record<string, unknown>;
    }[] = [],
    confirmedVersions = new Map<
      string,
      { versionId: string; credit: string }
    >();
  const report: { reclassifiedTracks?: number } & Record<
    | "sourceCovers"
    | "excluded"
    | "addedTracks"
    | "addedVersions"
    | "existingVersions"
    | "matchedTracks"
    | "skippedTitleMatches"
    | "linkedKnownWorks",
    number
  > = {
    sourceCovers: covers.length,
    excluded: excluded.filter((t) =>
      isBandoriCover(full.tracks.find((s) => s.id === t.trackId)!),
    ).length,
    addedTracks: 0,
    addedVersions: 0,
    existingVersions: 0,
    matchedTracks: 0,
    skippedTitleMatches: 0,
    linkedKnownWorks: 0,
  };
  function tag(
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
  for (const source of covers) {
    let target = findSourceTrack(data, source.id);
    const confirmation = (source.sources || [source.source])
      .map((s) => confirmedTieUps.get(s.id))
      .find(Boolean);
    if (
      confirmation &&
      source.sourceType?.split(",").includes("tie_up") &&
      source.title === confirmation.title
    ) {
      const sourceVersions = catalog.versions.filter(
        (v) => v.trackId === source.id,
      );
      const creditMatches = sourceVersions.filter(
        (v) =>
          v.performerIds
            .map((id) => catalog.performers.find((p) => p.id === id)?.name)
            .join("×") === confirmation.credit,
      );
      const known = data.tracks.find(
        (t) => t.id === confirmation.targetId && t.title === confirmation.title,
      );
      if (known && creditMatches.length === 1) {
        if (target && target.id !== known.id)
          throw Error("Reviewed tie-up source is linked to a different work");
        if (!target) {
          known.additionalIds = [
            ...new Set([...(known.additionalIds || []), source.id]),
          ];
          report.linkedKnownWorks++;
        }
        target = known;
        confirmedVersions.set(source.id, {
          versionId: creditMatches[0].id,
          credit: confirmation.credit,
        });
      }
    }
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
        continue;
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
    mapping.set(source.id, target.id);
  }
  for (const source of catalog.versions.filter((v) => mapping.has(v.trackId))) {
    const special = tag("bandori-cover", "邦多利翻唱", "特殊", "track");
    const track = data.tracks.find(
      (t) => t.id === mapping.get(source.trackId),
    )!;
    track.tagIds = [...new Set([...track.tagIds, special])];
    if (data.versions.some((v) => v.id === source.id)) {
      report.existingVersions++;
      continue;
    }
    const confirmation = confirmedVersions.get(source.trackId);
    if (confirmation?.versionId === source.id) {
      if (
        data.versions.some(
          (v) =>
            v.trackId === track.id && v.displayName === confirmation.credit,
        )
      ) {
        report.existingVersions++;
        continue;
      }
      // Source credits confirm work identity, but are not reviewed library credits.
      const pending = tag(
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
      continue;
    }
    if (data.versions.some((v) => v.trackId === track.id)) {
      report.existingVersions++;
      continue;
    }
    const pending = tag(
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
  report.reclassifiedTracks = applyBandoriCoverLabels(data);
  return { library: data, report, reviews };
}

export async function importBandoriCoversLibrary(
  pool: Pool,
  full: MetadataCatalog,
  originalCredits: OriginalCreditSource = { records: [], failures: [] },
) {
  return transaction(pool, async (client) => {
    const current = (await libraryRepository.lockTaskLibrary(client)).rows[0];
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
      await saveHistorySnapshot(client, current.version, current.data, {
        background: true,
      });
      await libraryRepository.writeTaskLibrary(client, [data, randomUUID()]);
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
