import type { Pool, PoolClient } from "pg";
import type { LibraryData } from "../../modules/library/model.js";
import type { MetadataCatalog, MetadataReview } from "./catalog.js";
import * as repository from "./repository.js";
import { key } from "../../modules/metadata/identity.js";
import { review } from "./rules/model.js";
import { transaction } from "../../infra/db/database.js";
import { splitBandoriPerformerCredits } from "./metadata-performers.js";
import { appendImportedTrack, findSourceTrack } from "./import-review.js";

// Sidecar tables preserve the existing library JSON and all manually maintained fields.
export async function importMetadata(
  pool: Pool,
  catalog: MetadataCatalog,
  existingClient: PoolClient | null = null,
) {
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const operation = async (client: PoolClient) => {
    for (const project of catalog.projects)
      await repository.saveProject(client, [
        project.id,
        project.name,
        project.source,
      ]);
    for (const [kind, items] of [
      ["track", catalog.tracks],
      ["performer", catalog.performers],
      ["version", catalog.versions],
    ] as const) {
      for (const item of items) {
        const sources = item.sources || [item.source];
        await repository.saveEntity(client, [
          item.id,
          kind,
          item.projectId,
          item,
        ]);
        for (const source of sources)
          await repository.saveSource(client, [
            source!.id,
            item.id,
            source!.sourceId,
            source!.url,
            source!.collectedAt,
          ]);
      }
    }
    for (const version of catalog.versions) {
      await repository.setVersionTrack(client, [version.id, version.trackId]);
      await repository.clearVersionPerformers(client, [version.id]);
      for (const performerId of new Set([
        ...version.performerIds,
        ...(version.vocalistIds || []),
      ]))
        await repository.linkPerformer(client, [version.id, performerId]);
    }
    for (const item of catalog.reviews)
      await repository.saveReview(client, [
        item.id,
        item.reason,
        item.evidence,
      ]);
    return {
      tracks: catalog.tracks.length,
      versions: catalog.versions.length,
      performers: catalog.performers.length,
    };
  };
  return existingClient
    ? operation(existingClient)
    : transaction(pool, operation);
}
export function validateCatalog(catalog: MetadataCatalog) {
  if (catalog.schemaVersion !== 1)
    throw new Error("Unsupported metadata schema");
  const sets = {} as Record<
    "projects" | "tracks" | "performers" | "versions" | "reviews",
    Set<string>
  >;
  for (const field of [
    "projects",
    "tracks",
    "performers",
    "versions",
    "reviews",
  ] as const) {
    if (!Array.isArray(catalog[field])) throw new Error(`Missing ${field}`);
    sets[field] = new Set(catalog[field].map((item) => item.id));
    if (sets[field].size !== catalog[field].length)
      throw new Error(`Duplicate ${field} IDs`);
  }
  for (const item of [
    ...catalog.tracks,
    ...catalog.performers,
    ...catalog.versions,
  ]) {
    if (!sets.projects.has(item.projectId)) throw new Error("Unknown project");
    for (const source of item.sources || [item.source]) {
      const project = catalog.projects.find((p) => p.id === item.projectId);
      if (
        !source?.id ||
        !source.sourceId ||
        !source.url ||
        !(project!.sources || [project!.source]).includes(source.source) ||
        !Number.isFinite(Date.parse(source.collectedAt))
      )
        throw new Error("Invalid source");
      const hostname = new URL(source.url).hostname;
      const expected = {
        llfans: ["ll-fans.jp", "api.ll-fans.jp"],
        llwiki: ["llwiki.org"],
        bandori: ["bandori.miraheze.org"],
        fujiwarahaji: ["fujiwarahaji.me", "api.fujiwarahaji.me"],
        bestdori: ["bestdori.com"],
        moenotes: ["bdon.moe", "metadata.bdon.moe"],
      }[source.source];
      if (!expected?.includes(hostname))
        throw new Error("Source outside project origin");
    }
  }
  for (const version of catalog.versions) {
    if (
      !sets.tracks.has(version.trackId) ||
      !Array.isArray(version.performerIds) ||
      !version.performerIds.length ||
      version.performerIds.some((id) => !sets.performers.has(id))
    )
      throw new Error("Dangling version association");
    if (
      catalog.tracks.find((t) => t.id === version.trackId)!.projectId !==
        version.projectId ||
      version.performerIds.some(
        (id) =>
          catalog.performers.find((p) => p.id === id)!.projectId !==
          version.projectId,
      )
    )
      throw new Error("Cross-project version association");
    if (
      version.vocalistIds &&
      (!Array.isArray(version.vocalistIds) ||
        version.vocalistIds.some(
          (id) =>
            !sets.performers.has(id) ||
            catalog.performers.find((p) => p.id === id)!.projectId !==
              version.projectId,
        ))
    )
      throw new Error("Dangling vocalist association");
  }
}

// Conservative preview adapter for existing Track/SongVersion/Tag UI data. It only appends;
// existing title matches are queued for review rather than modifying manual records.
export function previewLibrary(catalog: MetadataCatalog, library: LibraryData) {
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const result = structuredClone(library),
    reviews = { reviews: [] as MetadataReview[] };
  const trackIds = new Map<string, string>();
  for (const track of catalog.tracks) {
    const target =
      findSourceTrack(result, track.id) ||
      appendImportedTrack(result, {
        id: track.id,
        title: track.title,
        aliases: track.aliases || [],
        note: "",
        tagIds: [],
      });
    trackIds.set(track.id, target.id);
    if (target.importReview?.status === "pending")
      review(reviews, "existing_library_title_match", {
        trackId: track.id,
        title: track.title,
        candidateIds: target.importReview.candidateIds,
      });
  }
  const usedCredits = new Set(
    catalog.versions.flatMap((v) => [
      ...v.performerIds,
      ...(v.vocalistIds || []),
    ]),
  );
  for (const performer of catalog.performers.filter((p) =>
    usedCredits.has(p.id),
  )) {
    const id = `performer-metadata:${key(performer.id)}`;
    if (!result.tags.some((t) => t.id === id))
      result.tags.push({
        id,
        name: performer.name,
        aliases: [],
        category: "performer",
        scope: "songVersion",
        status: "active",
      });
  }
  for (const version of catalog.versions) {
    if (
      !trackIds.has(version.trackId) ||
      result.versions.some((v) => v.id === version.id)
    )
      continue;
    const creditIds = [
      ...new Set([...version.performerIds, ...(version.vocalistIds || [])]),
    ];
    result.versions.push({
      id: version.id,
      trackId: trackIds.get(version.trackId)!,
      displayName: creditIds
        .map((id) => catalog.performers.find((p) => p.id === id)!.name)
        .join(" × "),
      note: "",
      tagIds: creditIds.map((id) => `performer-metadata:${key(id)}`),
    });
  }
  return { library: result, reviews: reviews.reviews };
}
