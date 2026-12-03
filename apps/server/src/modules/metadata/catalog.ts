import { key } from "./identity.js";
import type { SourceReference } from "@/modules/library/model.js";

/** Collection sidecar schema. Existing Library/Track/SongVersion remains unchanged. */
export interface MetadataSource extends SourceReference {
  source:
    "llfans" | "llwiki" | "bandori" | "fujiwarahaji" | "bestdori" | "moenotes";
}
export interface MetadataProject {
  id: string;
  name: string;
  source: MetadataSource["source"];
  sources?: MetadataSource["source"][];
  origin: string;
  api: string;
}
interface SourcedMetadata {
  source: MetadataSource;
  sources?: MetadataSource[];
}
export interface MetadataTrack extends SourcedMetadata {
  id: string;
  projectId: string;
  subproject: string | null;
  title: string;
  aliases: string[] | null;
  language: string | null;
  songType: "original" | "cover" | null;
  sourceType: string | null;
  typeConflict?: boolean;
}
export interface MetadataPerformer extends SourcedMetadata {
  id: string;
  projectId: string;
  name: string;
  kind: "person" | "group" | null;
  aliases?: string[] | null;
  cv?: string | null;
  sourceEnsembleId?: string;
}
export interface MetadataVersion {
  id: string;
  trackId: string;
  projectId: string;
  performerIds: string[];
  variant: string[];
  language?: string | null;
  songType: "original" | "cover" | null;
  sources: MetadataSource[];
  source?: MetadataSource;
  vocalistIds?: string[];
}
export interface MetadataReview {
  id: string;
  status: "pending" | "resolved" | "ignored";
  reason: string;
  evidence: Record<string, unknown>;
}
export interface MetadataCatalog {
  schemaVersion: 1;
  projects: MetadataProject[];
  tracks: MetadataTrack[];
  performers: MetadataPerformer[];
  versions: MetadataVersion[];
  sources: MetadataSource[];
  reviews: MetadataReview[];
}

export const idolmasterProject: MetadataProject = {
  id: "idolmaster",
  name: "アイドルマスター",
  source: "fujiwarahaji",
  origin: "https://fujiwarahaji.me",
  api: "https://api.fujiwarahaji.me/v4/",
};

export const projects: MetadataProject[] = [
  {
    id: "love-live",
    name: "Love Live!",
    source: "llwiki",
    origin: "https://llwiki.org",
    api: "https://llwiki.org/api.php",
  },
  {
    id: "bang-dream",
    name: "BanG Dream!",
    source: "bandori",
    origin: "https://bandori.miraheze.org",
    api: "https://bandori.miraheze.org/w/api.php",
  },
  idolmasterProject,
];
export const emptyCatalog = (): MetadataCatalog => ({
  schemaVersion: 1,
  projects,
  tracks: [],
  performers: [],
  versions: [],
  sources: [],
  reviews: [],
});
export function sourceRef(
  project: MetadataProject,
  id: string,
  url: string,
  collectedAt: string,
) {
  return {
    id: `${project.source}:${id}`,
    source: project.source,
    sourceId: String(id),
    url,
    collectedAt,
  };
}
export function review(
  catalog: { reviews: MetadataReview[] },
  reason: string,
  evidence: Record<string, unknown>,
) {
  const id = key(reason, evidence);
  if (!catalog.reviews.some((r) => r.id === id))
    catalog.reviews.push({ id, status: "pending", reason, evidence });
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
