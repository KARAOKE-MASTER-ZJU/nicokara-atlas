import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { transaction } from "@/infra/db/database.js";
import type { DetailedVideo, SourceInput } from "@atlas/bilibili";
import { detectImportSource, parseImportSource } from "@atlas/bilibili";
import type { LibraryRow } from "@/modules/library/model.js";
import { appendImportPart, unclassifiedTrack } from "./parts.js";
import { saveImportedLibrary } from "./library-write.js";
import { saveResourceReview } from "./reviews.js";
import { choosePartDestination, planVideoParts } from "./attribution.js";
import { enqueueImport } from "./enqueue.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as importRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

export async function createImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
) {
  const source = value as SourceInput | { kind?: "auto"; input: string };
  if (!source || typeof source.input !== "string" || source.input.length > 2000)
    throw Object.assign(Error("请输入来源链接或 ID"), { status: 400 });
  let input: SourceInput;
  try {
    const parsed =
      source.kind && source.kind !== "auto"
        ? { kind: source.kind, input: source.input }
        : detectImportSource(source.input);
    parseImportSource(parsed.kind, parsed.input);
    input = { kind: parsed.kind, input: parsed.input.trim() };
  } catch (error) {
    throw Object.assign(error as Error, { status: 400 });
  }
  return transaction(pool, async (client) => {
    await queueRepository.lockSubmissions(client);
    return enqueueImport(
      client,
      input,
      input.kind === "video" ? 1 : null,
      actor,
    );
  });
}

export async function importItem(
  client: PoolClient,
  row: LibraryRow,
  item: DetailedVideo,
  jobId: string,
  actor: Actor | null,
  prepared?: PreparedSource,
) {
  if (item.metadataComplete === false || !item.parts?.length)
    throw Error("视频分P目录不完整，请重试");
  const data = structuredClone(row.data);
  // Normally title matching finishes before either row is locked. A concurrent edit
  // invalidates the plan, so only its authorizing library version can be reused here.
  const plan =
    prepared && prepared.snapshot.version === row.version
      ? prepared.plan
      : planVideoParts(data, item);
  let added = 0;
  let pending = 0;
  for (const part of plan.parts) {
    const review = (await importRepository.readReviewStatus(client, [part.id]))
      .rows[0];
    const catalogExtended =
      data.tracks.length !== plan.trackCount ||
      data.versions.length !== plan.versionCount;
    const destination = choosePartDestination(
      data,
      item,
      part,
      catalogExtended,
      review?.status,
    );
    switch (destination.kind) {
      case "track":
        added += appendImportPart(
          data,
          item,
          part.entry.part,
          destination.trackId,
          destination.versionId,
        );
        break;
      case "unclassified":
        added += appendImportPart(
          data,
          item,
          part.entry.part,
          unclassifiedTrack(data).id,
        );
        break;
      case "review":
        pending += await saveResourceReview(
          client,
          jobId,
          item,
          destination.entry,
          { reopenResolved: review?.status === "resolved" },
        );
        break;
      case "skip":
        break;
    }
  }
  if (added) await saveImportedLibrary(client, row, data, actor, jobId);
  return { added, pending, filtered: item.parts.length - plan.parts.length };
}

export interface PreparedSource {
  snapshot: LibraryRow;
  plan: ReturnType<typeof planVideoParts>;
}

export async function prepareSourceParts(
  db: DatabaseQuery,
  item: DetailedVideo,
): Promise<PreparedSource | undefined> {
  if (item.metadataComplete === false || !item.parts?.length) return;
  const snapshot = await libraryRepository.readCurrent(db);
  if (!snapshot) return;
  return {
    snapshot,
    plan: planVideoParts(snapshot.data, item),
  };
}
