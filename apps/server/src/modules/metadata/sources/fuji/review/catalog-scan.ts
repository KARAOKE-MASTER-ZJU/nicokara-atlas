import { join } from "node:path";
import type {
  MetadataCatalog,
  MetadataProject,
} from "@/modules/metadata/catalog.js";
import { review, sourceRef } from "@/modules/metadata/catalog.js";
import type { HttpClient } from "@/modules/metadata/collection/http-client.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import { key } from "@/modules/metadata/identity.js";
import { addTrack } from "@/modules/metadata/sources/fuji/catalog.js";
import type {
  DirectoryRow,
  Taxonomy,
  Credit,
  RecordingRow,
  FujiId,
} from "@/modules/metadata/sources/fuji/types.js";

function storePerformer(
  catalog: MetadataCatalog,
  project: MetadataProject,
  credit: Credit,
  at: string,
) {
  const id = `${project.source}:${credit.type}:${credit.tax_id}`;
  const value = {
    id,
    projectId: project.id,
    name: credit.name,
    kind: credit.type === "unit" ? ("group" as const) : ("person" as const),
    source: sourceRef(
      project,
      credit.type + ":" + credit.tax_id,
      credit.link,
      at,
    ),
  };
  const previous = catalog.performers.find((performer) => performer.id === id);
  if (previous) {
    if (previous.name !== credit.name)
      review(catalog, "performer_name_changed", {
        performerId: id,
        previous: previous.name,
        incoming: credit.name,
      });
    Object.assign(previous, value);
  } else catalog.performers.push(value);
  return id;
}
function addRecording(
  catalog: MetadataCatalog,
  project: MetadataProject,
  disc: Taxonomy,
  row: RecordingRow,
  index: number,
  flags: string[],
  collectedAt: string,
) {
  const track = catalog.tracks.find(
    (t) => t.id === project.source + ":music:" + row.song_id,
  );
  if (!track) {
    review(catalog, "song_not_in_directory", {
      discId: disc.tax_id,
      songId: row.song_id,
    });
    return;
  }
  if (disc.setlist !== true) {
    review(catalog, "disc_without_recording_level_setlist", {
      trackId: track.id,
      discId: disc.tax_id,
    });
    return;
  }
  const members = Array.isArray(row.member) ? row.member : [];
  const units = Array.isArray(row.unit) ? row.unit : [];
  const credits = [...units, ...members];
  if (
    row.member_text ||
    credits.some((credit) => !credit.tax_id || !credit.name)
  ) {
    review(catalog, "unstructured_performer_credit", {
      trackId: track.id,
      discId: disc.tax_id,
      index,
      memberText: row.member_text || null,
    });
    return;
  }
  if (!credits.length) {
    review(catalog, "missing_recording_performer", {
      trackId: track.id,
      discId: disc.tax_id,
      index,
    });
    return;
  }
  const performerIds = [
    ...new Set(
      credits.map((p) => storePerformer(catalog, project, p, collectedAt)),
    ),
  ].sort();
  // Keep distinct arrangements separate even when all credited singers match.
  const variant = flags
    .filter((flag) => !["orig", "gamever", ""].includes(flag))
    .sort();
  const id = "metadata:" + key(track.id, performerIds, variant);
  const evidence = sourceRef(
    project,
    `disc:${disc.tax_id}:song:${row.song_id}:row:${index}`,
    disc.link,
    collectedAt,
  );
  const prior = catalog.versions.find(
    (version) =>
      version.id !== id && version.sources.some((s) => s.id === evidence.id),
  );
  if (prior) {
    review(catalog, "recording_credit_changed", {
      sourceId: evidence.id,
      previousVersion: prior.id,
      incomingVersion: id,
    });
    return;
  }
  const existing = catalog.versions.find((version) => version.id === id);
  if (!existing) {
    catalog.versions.push({
      id,
      trackId: track.id,
      projectId: project.id,
      performerIds,
      variant,
      language: null,
      songType: track.songType,
      sources: [evidence],
    });
    return;
  }
  const matched = existing.sources.find((s) => s.id === evidence.id);
  if (matched) Object.assign(matched, evidence);
  else existing.sources.push(evidence);
}

export function addDisc(
  catalog: MetadataCatalog,
  project: MetadataProject,
  disc: Taxonomy,
  collectedAt: string,
) {
  const rows = disc.song ?? disc.music;
  if (disc.type !== "disc" || !Array.isArray(rows))
    throw Error("Invalid disc response");
  let skipped = 0;
  for (const [index, row] of rows.entries()) {
    if (!row.song_id) continue; // Discs can include MC segments without a song identity.
    const flags = Array.isArray(row.flag)
      ? row.flag
      : String(row.flag || "").split(",");
    if (flags.includes("offvocal")) {
      skipped++;
      continue;
    }
    addRecording(catalog, project, disc, row, index, flags, collectedAt);
  }
  return skipped;
}

interface Scan {
  http: HttpClient;
  project: MetadataProject;
  catalog: MetadataCatalog;
  out: string;
  refresh: boolean;
  ttl: number;
  limit: number;
  checkpoint: {
    details: Record<string, number>;
    discs: Record<string, number>;
  };
  progress: {
    status: string;
    directoryTracks?: number;
    detailsProcessed?: number;
    skippedOffVocal?: number;
    pendingDetails?: number;
  };
  save: () => Promise<void>;
  fail: (stage: string, url: string, error: unknown) => void;
  hasFailure: () => boolean;
}
async function scanDetail(scan: Scan, id: string) {
  const { http, project, catalog, out, refresh, checkpoint, ttl, progress } =
    scan;
  const { data } = await http.request<{
    song_id: FujiId;
    type: string;
    name: string;
    kana?: string;
    disc?: { tax_id: FujiId }[];
  }>(project.api + "music?id=" + encodeURIComponent(id), { force: refresh });
  if (String(data.song_id) !== id || data.type !== "music")
    throw Error("Invalid song detail");
  // The manual scan records only catalogue fields. Lyrics, movie and media URLs are never followed.
  await atomicJson(join(out, "detail-" + id + ".json"), {
    song_id: data.song_id,
    name: data.name,
    kana: data.kana ?? null,
    disc: data.disc ?? null,
  });
  const discs = Array.isArray(data.disc) ? data.disc : [];
  if (!discs.length)
    review(catalog, "no_recording_level_evidence", {
      trackId: project.source + ":music:" + id,
    });
  let complete = true;
  for (const disc of discs) {
    const discId = String(disc.tax_id);
    const last = checkpoint.discs[discId];
    if (!refresh && last && Date.now() - last < ttl) continue;
    const url = project.api + "tax?id=" + encodeURIComponent(discId);
    try {
      const response = await http.request<Taxonomy>(url, { force: refresh });
      progress.skippedOffVocal =
        (progress.skippedOffVocal ?? 0) +
        addDisc(catalog, project, response.data, response.collectedAt);
      checkpoint.discs[discId] = Date.now();
    } catch (error) {
      complete = false;
      scan.fail("disc", url, error);
    }
  }
  if (complete) checkpoint.details[id] = Date.now();
}

export async function scanFujiCatalog(scan: Scan) {
  const { http, catalog, project, refresh, checkpoint, progress, ttl } = scan;
  const guidance = await http.request(project.origin + "/llms.txt", {
    json: false,
  });
  if (!guidance.data.includes("https://api.fujiwarahaji.me/v4/list?type=music"))
    throw Error("Public API guidance changed; review required");
  await http.verifyPolicy("https://api.fujiwarahaji.me", {
    documentedApi: true,
  });
  const listing = await http.request<DirectoryRow[]>(
    project.api + "list?type=music",
    { force: refresh },
  );
  if (!Array.isArray(listing.data)) throw Error("Invalid music directory");
  for (const row of listing.data)
    addTrack(catalog, project, row, listing.collectedAt);
  Object.assign(progress, {
    status: "collecting",
    directoryTracks: listing.data.length,
    detailsProcessed: 0,
    skippedOffVocal: 0,
  });
  await scan.save();
  let processed = 0;
  // Prioritise older checkpoints so a bounded daily run eventually visits every song.
  const queue = [...listing.data].sort(
    (a, b) =>
      (checkpoint.details[String(a.song_id)] || 0) -
      (checkpoint.details[String(b.song_id)] || 0),
  );
  for (const row of queue) {
    const id = String(row.song_id);
    if (
      !refresh &&
      checkpoint.details[id] &&
      Date.now() - checkpoint.details[id] < ttl
    )
      continue;
    if (processed >= scan.limit) break;
    processed++;
    try {
      await scanDetail(scan, id);
    } catch (error) {
      scan.fail("music_detail", project.api + "music?id=" + id, error);
    }
    progress.detailsProcessed = processed;
    await scan.save();
    if (processed % 10 === 0)
      console.log(
        `idolmaster: ${processed} details; ${catalog.versions.length} verified versions`,
      );
  }
  progress.pendingDetails = listing.data.filter(
    (row) =>
      !checkpoint.details[String(row.song_id)] ||
      Date.now() - checkpoint.details[String(row.song_id)] >= ttl,
  ).length;
  progress.status = progress.pendingDetails
    ? "partial"
    : scan.hasFailure()
      ? "partial_failed"
      : "directory_processed";
}
