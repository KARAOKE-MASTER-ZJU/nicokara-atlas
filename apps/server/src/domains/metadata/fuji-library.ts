import type { PoolClient } from "pg";
import type { LibraryData, LibraryTag } from "../../modules/library/model.js";
import type { FujiSong } from "./model.js";
import * as libraryRepository from "../../modules/library/repository.js";
import * as repository from "./repository.js";
import { queueImportedSongs } from "./metadata-resource-search.js";
import { validateLibrary } from "../../modules/library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "../../modules/library/tags.js";
import { key } from "../../modules/metadata/identity.js";
import { labels } from "./rules/fuji-labels.js";
import { appendImportedTrack, findSourceTrack } from "./import-review.js";
import {
  applyLlLibraryPolicy,
  bigBangSourceBindings,
} from "../../modules/metadata/reconcile/llfans-fuji.js";
import { persistReconciliation } from "../../modules/metadata/reconcile/references.js";
import type { LibraryPolicyReport } from "../../modules/metadata/reconcile/merge.js";
import { finalImportUpdates } from "./library-import-stats.js";
import { excludedFujiSongIds } from "./rules/fuji-policy.js";
import { applyFujiLibraryPolicy } from "./fuji-library-policy.js";
export function mergeFujiLibrary(
  current: LibraryData,
  songs: FujiSong[],
  previous: FujiSong[] = [],
) {
  let library = structuredClone(current);
  const old = new Map(previous.map((s) => [String(s.songId), s]));
  const report: {
    addedTracks: number;
    addedVersions: number;
    updatedTracks: number;
    updatedVersions: number;
    manualOverrides: { songId: string; field: string }[];
    sourceRemovedIds: string[];
    policy?: LibraryPolicyReport;
    fujiPolicy?: ReturnType<typeof applyFujiLibraryPolicy>;
  } = {
    addedTracks: 0,
    addedVersions: 0,
    updatedTracks: 0,
    updatedVersions: 0,
    manualOverrides: [],
    sourceRemovedIds: previous
      .filter(
        (p) =>
          !excludedFujiSongIds.has(String(p.songId)) &&
          !songs.some((s) => s.songId === p.songId),
      )
      .map((p) => p.songId),
  };
  for (const t of library.tags)
    if (t.id.startsWith("llfans:series:")) t.category = "系列与组合";
  function tag(
    id: string,
    name: string,
    category: string,
    scope: LibraryTag["scope"],
  ) {
    let t =
      library.tags.find((t) => t.id === id) ||
      library.tags.find(
        (t) => t.name === name && t.category === category && t.scope === scope,
      );
    if (!t) {
      t = { id, name, category, scope, aliases: [], status: "active" };
      library.tags.push(t);
    } else Object.assign(t, { name, category, scope });
    return t.id;
  }
  const project = tag(
    "metadata-project:idolmaster",
    "アイドルマスター",
    "企划",
    "track",
  );
  for (const s of songs) {
    if (excludedFujiSongIds.has(String(s.songId))) continue;
    const seriesName = labels[s.musicType];
    if (!seriesName)
      throw Error(`Unsupported Idolmaster music_type: ${s.musicType}`);
    const id = `fujiwarahaji:music:${s.songId}`,
      prior = old.get(s.songId),
      series = tag(
        `fujiwarahaji:series:${s.musicType}`,
        seriesName,
        "系列与组合",
        "track",
      );
    const attribution = `来源：アイマス楽曲DB ふじわらはじめ ${s.sourceUrl}\nCC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n歌曲关联成员／组合名义，经结构化整理，不代表一个录音版本的完整阵容。`;
    let track = findSourceTrack(library, id);
    if (!track) {
      track = appendImportedTrack(library, {
        id,
        title: s.title,
        aliases: [],
        note: attribution,
        tagIds: [project, series],
      });
      report.addedTracks++;
    } else {
      const before = JSON.stringify(track);
      if (prior && track.title === prior.title) track.title = s.title;
      else if (track.title !== s.title)
        report.manualOverrides.push({ songId: s.songId, field: "title" });
      track.tagIds = [
        ...new Set([
          ...track.tagIds.filter(
            (t) =>
              !t.startsWith("fujiwarahaji:series:") &&
              !t.startsWith("fujiwarahaji:unit:"),
          ),
          project,
          series,
        ]),
      ];
      if (JSON.stringify(track) !== before) report.updatedTracks++;
    }
    const versionId = `fujiwarahaji:associated:${s.songId}`,
      display = s.credits.map((p) => p.name).join("、");
    const singerTags = s.credits.map((p) =>
      tag(
        `performer-fuji:${key(p.type, p.tax_id ?? p.name)}`,
        p.name,
        "performer",
        "songVersion",
      ),
    );
    let version = library.versions.find(
      (v) => v.id === versionId || (v.additionalIds || []).includes(versionId),
    );
    if (!version) {
      version = {
        id: versionId,
        trackId: track.id,
        displayName: display,
        note: `${s.kind}\n${attribution}\n依据：${s.sourceUrls.join("；")}`,
        tagIds: singerTags,
      };
      library.versions.push(version);
      report.addedVersions++;
    } else {
      const before = JSON.stringify(version);
      if (
        prior &&
        version.displayName === prior.credits.map((p) => p.name).join("、")
      ) {
        version.displayName = display;
        version.tagIds = [
          ...new Set([
            ...version.tagIds.filter(
              (id) =>
                library.tags.find((t) => t.id === id)?.category !== "performer",
            ),
            ...singerTags,
          ]),
        ];
      } else if (version.displayName !== display)
        report.manualOverrides.push({ songId: s.songId, field: "singers" });
      if (JSON.stringify(version) !== before) report.updatedVersions++;
    }
  }
  const reconciled = applyLlLibraryPolicy(library);
  library = reconciled.library;
  report.policy = reconciled.report;
  report.fujiPolicy = applyFujiLibraryPolicy(library);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  Object.assign(report, finalImportUpdates(current, library));
  return {
    library: validateLibrary(library),
    report: report as typeof report & { policy: LibraryPolicyReport },
  };
}
export async function importFujiLibrary(client: PoolClient, songs: FujiSong[]) {
  const current = await libraryRepository.lockLibrary(client);
  if (!current) throw Error("Missing production library");
  const previous = (await repository.readFujiSources(client)).rows
    .map((r) => r.source_data.fuji)
    .filter((song): song is FujiSong => Boolean(song));
  const { library, report } = mergeFujiLibrary(current.data, songs, previous);
  const changed = JSON.stringify(library) !== JSON.stringify(current.data);
  await persistReconciliation(
    client,
    report.policy,
    bigBangSourceBindings(library),
  );
  if (changed) {
    await libraryRepository.replaceLockedLibrary(client, current, library);
  }
  const resourceSearch = await queueImportedSongs(
    client,
    current.data,
    library,
  );
  return {
    ...report,
    changed,
    resourceSearch,
    totalFujiSongs: library.tracks.filter((t) =>
      t.id.startsWith("fujiwarahaji:music:"),
    ).length,
  };
}
