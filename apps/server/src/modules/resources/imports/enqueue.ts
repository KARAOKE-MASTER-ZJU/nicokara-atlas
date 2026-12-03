import type { PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { SourceInput } from "@atlas/bilibili";
import type { ManualSource } from "@/modules/resources/queue/model.js";
import * as importRepository from "./repository.js";

export async function enqueueImport(
  client: PoolClient,
  source: SourceInput | ManualSource,
  total: number | null,
  actor?: Actor | null,
) {
  // The caller holds the submission lock. It covers the lookup and the insert so a repeated source reuses the active job.
  const encoded = JSON.stringify(source);
  const existing = (await importRepository.findActiveImport(client, [encoded]))
    .rows[0];
  if (existing) return existing;
  const job = (
    await importRepository.insertImport(client, [
      randomUUID(),
      encoded,
      JSON.stringify({ page: 1, position: 0 }),
      total,
    ])
  ).rows[0];
  if (actor) {
    await importRepository.writeImportActor(client, [
      job.id,
      JSON.stringify(actor),
    ]);
    await recordActivity(
      client,
      actor,
      source.kind === "manual" ? "import.manual-submit" : "import.submit",
      { jobId: job.id, source },
    );
  }
  return job;
}
