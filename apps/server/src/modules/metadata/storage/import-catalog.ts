import type { PoolClient } from "pg";
import {
  validateCatalog,
  type MetadataCatalog,
} from "@/modules/metadata/catalog.js";
import { splitBandoriPerformerCredits } from "@/modules/metadata/sources/bandori/performers.js";
import * as repository from "./repository.js";
async function writeEntities(client: PoolClient, catalog: MetadataCatalog) {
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
}
async function writeVersionLinks(client: PoolClient, catalog: MetadataCatalog) {
  for (const version of catalog.versions) {
    await repository.setVersionTrack(client, [version.id, version.trackId]);
    await repository.clearVersionPerformers(client, [version.id]);
    for (const performerId of new Set([
      ...version.performerIds,
      ...(version.vocalistIds || []),
    ]))
      await repository.linkPerformer(client, [version.id, performerId]);
  }
}
/** The caller owns the transaction so a source can commit its sidecar and library together or separately. */
export async function storeCatalog(client: PoolClient, input: MetadataCatalog) {
  const catalog = splitBandoriPerformerCredits(input);
  validateCatalog(catalog);
  for (const project of catalog.projects)
    await repository.saveProject(client, [
      project.id,
      project.name,
      project.source,
    ]);
  await writeEntities(client, catalog);
  await writeVersionLinks(client, catalog);
  for (const item of catalog.reviews)
    await repository.saveReview(client, [item.id, item.reason, item.evidence]);
  return {
    tracks: catalog.tracks.length,
    versions: catalog.versions.length,
    performers: catalog.performers.length,
  };
}
