import type { Pool, PoolClient } from "pg";
import type { LibraryData, LibraryTag } from "../library/model.js";
import type { LlSong, LibraryPolicyReport } from "./model.js";
import * as libraryRepository from "../library/task-repository.js";
import * as repository from "./repository.js";
import { saveHistorySnapshot } from "../library/history.js";
import { queueImportedSongs } from "./metadata-resource-search.js";
import { randomUUID } from "node:crypto";
import { transaction } from "../../db/database.js";
import { validateLibrary } from "../library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "../library/tags.js";
import { splitLlFansSingers, llFansSingerKey } from "./rules/llfans-singers.js";
import { appendImportedTrack, findSourceTrack } from "./import-review.js";
import { excludedLlSongs } from "./rules/llfans-policy.js";
import {
  applyLlLibraryPolicy,
  remapLlPolicyReferences,
} from "./llfans-policy.js";
import { finalImportUpdates } from "./library-import-stats.js";
export function mergeLlFansLibrary(
  current: LibraryData,
  selected: LlSong[],
  previous: LlSong[] = [],
) {
  const library = structuredClone(current),
    old = new Map(previous.map((r) => [String(r.song_id), r]));
  const report: {
    addedTracks: number;
    addedVersions: number;
    updatedTracks: number;
    updatedVersions: number;
    manualOverrides: { song_id: string; field: string }[];
    sourceRemovedIds: string[];
    policy?: LibraryPolicyReport;
  } = {
    addedTracks: 0,
    updatedTracks: 0,
    addedVersions: 0,
    updatedVersions: 0,
    manualOverrides: [],
    sourceRemovedIds: previous
      .filter(
        (r) =>
          !excludedLlSongs.has(String(r.song_id)) &&
          !selected.some((s) => s.song_id === r.song_id),
      )
      .map((r) => r.song_id),
  };
  function tag(
    id: string,
    name: string,
    category: string,
    scope: LibraryTag["scope"],
  ) {
    let t = library.tags.find((t) => t.id === id);
    if (!t) {
      t = { id, name, category, scope, aliases: [], status: "active" };
      library.tags.push(t);
    } else Object.assign(t, { name, category, scope });
    return t.id;
  }
  const project = tag(
    "metadata-project:love-live",
    "Love Live!",
    "企划",
    "track",
  );
  for (const r of [...selected].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  )) {
    if (excludedLlSongs.has(String(r.song_id))) continue;
    const id = `llfans:track:${r.song_id}`,
      previousSource = old.get(r.song_id);
    const seriesIds = r.series.map((s) =>
      tag(`llfans:series:${s.id}`, s.name!, "系列与组合", "track"),
    );
    let track = findSourceTrack(library, id);
    if (!track) {
      track = appendImportedTrack(library, {
        id,
        title: r.title,
        aliases: [],
        note: "",
        tagIds: [project, ...seriesIds],
      });
      report.addedTracks++;
    } else {
      const before = JSON.stringify(track);
      if (!previousSource || track.title === previousSource.title)
        track.title = r.title;
      else if (track.title !== r.title)
        report.manualOverrides.push({ song_id: r.song_id, field: "title" });
      track.tagIds = [
        ...new Set([
          ...track.tagIds.filter((id) => !id.startsWith("llfans:series:")),
          project,
          ...seriesIds,
        ]),
      ];
      if (before !== JSON.stringify(track)) report.updatedTracks++;
    }
    // Stable library version ID keeps attached resources when source selection changes.
    const versionId = `llfans:selected:${r.song_id}`;
    const version = library.versions.find(
      (v) => v.id === versionId || (v.additionalIds || []).includes(versionId),
    );
    const singerIds = splitLlFansSingers(r.performer.name).map((name) => {
      const matching = library.tags.find(
        (t) =>
          t.scope === "songVersion" &&
          t.category === "performer" &&
          t.name === name,
      );
      return (
        matching?.id ||
        tag(
          `performer-llfans:${llFansSingerKey(name)}`,
          name,
          "performer",
          "songVersion",
        )
      );
    });
    if (!version) {
      library.versions.push({
        id: versionId,
        trackId: track.id,
        displayName: r.performer.name,
        note: "",
        tagIds: singerIds,
      });
      report.addedVersions++;
    } else {
      const before = JSON.stringify(version);
      if (
        !previousSource ||
        version.displayName === previousSource.performer.name
      ) {
        version.displayName = r.performer.name;
        version.tagIds = [
          ...new Set([
            ...version.tagIds.filter(
              (id) =>
                library.tags.find((t) => t.id === id)?.category !== "performer",
            ),
            ...singerIds,
          ]),
        ];
      } else if (version.displayName !== r.performer.name)
        report.manualOverrides.push({ song_id: r.song_id, field: "performer" });
      if (before !== JSON.stringify(version)) report.updatedVersions++;
    }
  }
  // Keep other projects in their existing positions, order the LL block numerically.
  const ll = library.tracks
    .filter((t) => /^llfans:track:\d+$/.test(t.id))
    .sort(
      (a, b) => Number(a.id.split(":").at(-1)) - Number(b.id.split(":").at(-1)),
    );
  let index = 0;
  library.tracks = library.tracks.map((t) =>
    /^llfans:track:\d+$/.test(t.id) ? ll[index++] : t,
  );
  report.policy = applyLlLibraryPolicy(library);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  Object.assign(report, finalImportUpdates(current, library));
  return {
    library: validateLibrary(library),
    report: report as typeof report & { policy: LibraryPolicyReport },
  };
}
export async function importLlFansLibrary(
  pool: Pool,
  selected: LlSong[],
  existingClient: PoolClient | null = null,
) {
  const operation = async (client: PoolClient) => {
    const current = (await libraryRepository.lockTaskLibrary(client)).rows[0];
    if (!current) throw Error("Missing production library");
    const state = (await repository.readLlSources(client)).rows
      .map((r) => r.source_data.llfans)
      .filter((song): song is LlSong => Boolean(song));
    const { library, report } = mergeLlFansLibrary(
      current.data,
      selected,
      state,
    );
    const changed = JSON.stringify(library) !== JSON.stringify(current.data);
    await remapLlPolicyReferences(client, library, report.policy);
    if (changed) {
      await saveHistorySnapshot(client, current.version, current.data, {
        background: true,
      });
      await libraryRepository.writeTaskLibrary(client, [library, randomUUID()]);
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
      totalLlSongs: library.tracks.filter((t) =>
        t.id.startsWith("llfans:track:"),
      ).length,
    };
  };
  return existingClient
    ? operation(existingClient)
    : transaction(pool, operation);
}
