import type { Pool } from "pg";
import type { LibraryData } from "../library/model.js";
import type { MetadataCatalog } from "./catalog.js";
import * as libraryRepository from "../library/task-repository.js";
import * as repository from "./repository.js";
import { saveHistorySnapshot } from "../library/history.js";
import { queueImportedSongs } from "./metadata-resource-search.js";
import { randomUUID } from "node:crypto";
import { transaction } from "../../db/database.js";
import { previewLibrary } from "./metadata.js";
import { validateLibrary } from "../library/model.js";
import { enforceRecordingStatus } from "../library/tags.js";
import { splitBandoriPerformerCredits } from "./metadata-performers.js";
import { key } from "./rules/model.js";

export function repairMetadataSingerTags(
  library: LibraryData,
  catalog: MetadataCatalog,
) {
  const data = structuredClone(library),
    remap = new Map<string, string>();
  for (const tag of data.tags)
    if (tag.id.startsWith("metadata-performer:")) {
      const old = tag.id;
      tag.id = old.replace("metadata-performer:", "performer-metadata:");
      remap.set(old, tag.id);
    }
  for (const item of [...data.tracks, ...data.versions, ...data.videos])
    item.tagIds = item.tagIds.map((id) => remap.get(id) || id);
  const split = splitBandoriPerformerCredits(catalog),
    names = new Map(split.performers.map((p) => [p.id, p.name]));
  for (const source of split.versions) {
    const target = data.versions.find((v) => v.id === source.id);
    if (
      !target ||
      !target.tagIds.some((id) => id.startsWith("performer-metadata:"))
    )
      continue;
    const ids = source.performerIds.map(
      (id) => `performer-metadata:${key(id)}`,
    );
    for (const [index, id] of ids.entries())
      if (!data.tags.some((t) => t.id === id))
        data.tags.push({
          id,
          name: names.get(source.performerIds[index])!,
          category: "performer",
          scope: "songVersion",
          aliases: [],
          status: "active",
        });
    target.tagIds = [
      ...new Set([
        ...target.tagIds.filter((id) => !id.startsWith("performer-metadata:")),
        ...ids,
      ]),
    ];
    const raw = catalog.versions.find((v) => v.id === source.id),
      rawNames = raw!.performerIds.map(
        (id) => catalog.performers.find((p) => p.id === id)!.name,
      );
    const expected = source.performerIds.map((id) => names.get(id));
    if (
      [
        rawNames.join("、"),
        rawNames.join(" × "),
        expected.join("、"),
        expected.join(" × "),
      ].includes(target.displayName)
    )
      target.displayName = expected.join(" × ");
  }
  const used = new Set(
    [...data.tracks, ...data.versions, ...data.videos].flatMap((i) => i.tagIds),
  );
  data.tags = data.tags.filter(
    (t) => !t.id.startsWith("performer-metadata:") || used.has(t.id),
  );
  return data;
}

// Shared by production import and the database-free local preview.
export function mergeMetadataLibrary(
  current: LibraryData,
  catalog: MetadataCatalog,
) {
  const displayCatalog = {
    ...catalog,
    versions: catalog.versions.map((v) => ({ ...v, vocalistIds: [] })),
  };
  const repaired = repairMetadataSingerTags(current, displayCatalog);
  const { library, reviews } = previewLibrary(displayCatalog, repaired);
  const previousIds = new Set(current.tracks.map((t) => t.id));
  for (const project of catalog.projects) {
    const tracks = library.tracks.filter(
      (t) =>
        !previousIds.has(t.id) &&
        catalog.tracks.some((s) => s.id === t.id && s.projectId === project.id),
    );
    if (!tracks.length) continue;
    let tag = library.tags.find(
      (t) => t.scope === "track" && t.name === project.name,
    );
    if (!tag) {
      tag = {
        id: `metadata-project:${project.id}`,
        name: project.name,
        category: "企划",
        aliases: [],
        scope: "track",
        status: "active",
      };
      library.tags.push(tag);
    }
    for (const track of tracks) track.tagIds.push(tag.id);
  }
  const changed = JSON.stringify(library) !== JSON.stringify(current);
  const validated = validateLibrary(library);
  if (changed) enforceRecordingStatus(validated);
  return {
    library: validated,
    reviews,
    report: {
      addedTracks: library.tracks.length - current.tracks.length,
      addedVersions: library.versions.length - current.versions.length,
      pendingReviews: reviews.length,
      changed,
    },
  };
}

// Append only; lock the current library so edits cannot be lost during import.
export async function importMetadataLibrary(
  pool: Pool,
  catalog: MetadataCatalog,
) {
  return transaction(pool, async (client) => {
    const current = (await libraryRepository.lockTaskLibrary(client)).rows[0];
    if (!current)
      throw new Error(
        "Missing main library; refusing to initialise production data",
      );
    // Group credits are displayed in the website; individual vocalist evidence stays in metadata tables.
    const {
      library: validated,
      reviews,
      report,
    } = mergeMetadataLibrary(current.data, catalog);
    for (const item of reviews)
      await repository.saveReview(client, [
        item.id,
        item.reason,
        item.evidence,
      ]);
    if (!report.changed) return report;
    await saveHistorySnapshot(client, current.version, current.data, {
      background: true,
    });
    await libraryRepository.writeTaskLibrary(client, [validated, randomUUID()]);
    for (const item of [...catalog.tracks, ...catalog.versions])
      if (
        validated.tracks.some((t) => t.id === item.id) ||
        validated.versions.some((v) => v.id === item.id)
      )
        await repository.markEntityImported(client, [item.id]);
    return {
      ...report,
      resourceSearch: await queueImportedSongs(client, current.data, validated),
    };
  });
}
