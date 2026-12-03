import { scanFujiCatalog } from "@/modules/metadata/sources/fuji/review/catalog-scan.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { HttpClient } from "@/modules/metadata/collection/http-client.js";
import {
  atomicJson,
  readJson,
} from "@/modules/metadata/collection/snapshot-files.js";
import {
  projects,
  emptyCatalog,
  review,
  type MetadataProject,
  type MetadataCatalog,
} from "@/modules/metadata/catalog.js";
import { report, formatReport } from "./report.js";

type WikiPage = { ns: number; title: string; pageid: number };
interface WikiResponse {
  query?: {
    general?: unknown;
    allcategories?: { "*": string }[];
    categorymembers?: WikiPage[];
  };
  continue?: Record<string, string>;
}
type Progress = Parameters<typeof report>[2][string] & {
  categories?: number;
  candidatePages?: number;
  directoryTracks?: number;
};
type Fail = Parameters<typeof report>[1][number] & {
  status: number | null;
  at: string;
};
type Checkpoint = {
  details: Record<string, number>;
  discs: Record<string, number>;
  wiki: Record<string, unknown>;
};
async function wikiCategories(http: HttpClient, project: MetadataProject) {
  const site = await http.request<WikiResponse>(
    `${project.api}?action=query&meta=siteinfo&format=json`,
  );
  if (!site.data.query?.general) throw new Error("Invalid MediaWiki siteinfo");
  // Discover category names instead of assuming English/Chinese category conventions.
  let cursor: Record<string, string> | undefined = {};
  const categories: { "*": string }[] = [];
  do {
    const u = new URL(project.api);
    u.search = new URLSearchParams({
      action: "query",
      list: "allcategories",
      aclimit: "500",
      format: "json",
      ...cursor,
    }).toString();
    const response = await http.request<WikiResponse>(u.href);
    if (!Array.isArray(response.data.query?.allcategories))
      throw new Error("Invalid category directory");
    categories.push(...response.data.query.allcategories);
    cursor = response.data.continue;
  } while (cursor);
  return categories;
}
interface WikiScan {
  http: HttpClient;
  project: MetadataProject;
  out: string;
  checkpoint: Checkpoint;
  save: () => Promise<void>;
}
async function scanWikiCategories(
  queue: string[],
  { http, project, out, checkpoint, save }: WikiScan,
) {
  const visited = new Set<string>();
  const candidates = new Map<
    number,
    {
      sourceId: string;
      pageTitle: string;
      category: string;
      url: string;
      collectedAt: string;
      status: string;
    }
  >();
  while (queue.length) {
    const category = queue.shift()!;
    if (visited.has(category)) continue;
    visited.add(category);
    let continuation: Record<string, string> | undefined = {};
    do {
      const u = new URL(project.api);
      u.search = new URLSearchParams({
        action: "query",
        list: "categorymembers",
        cmtitle: category,
        cmlimit: "500",
        format: "json",
        ...continuation,
      }).toString();
      const response = await http.request<WikiResponse>(u.href);
      if (!Array.isArray(response.data.query?.categorymembers))
        throw new Error("Invalid song category directory");
      for (const page of response.data.query.categorymembers) {
        if (page.ns === 14) queue.push(page.title);
        else if (page.ns === 0)
          candidates.set(page.pageid, {
            sourceId: String(page.pageid),
            pageTitle: page.title,
            category,
            url: `${project.origin}/wiki/${encodeURIComponent(page.title)}`,
            collectedAt: response.collectedAt,
            status: "pending_song_classification",
          });
      }
      continuation = response.data.continue;
      checkpoint.wiki[project.id] = {
        category,
        continuation: continuation || null,
        visited: [...visited],
        queue,
      };
      await atomicJson(join(out, `${project.source}-candidates.json`), [
        ...candidates.values(),
      ]);
      await save();
    } while (continuation);
  }
  return candidates.size;
}
async function scanWiki(
  input: WikiScan,
  catalog: MetadataCatalog,
  progress: Record<string, Progress>,
) {
  const { http, project, out, save } = input;
  const categories = await wikiCategories(http, project);
  await atomicJson(join(out, `${project.source}-categories.json`), categories);
  // Candidate names are evidence for review, not an assertion that every category item is a song.
  const queue = categories
    .filter((c) => /歌曲|楽曲|(^|[ _])songs?($|[ _])/i.test(c["*"]))
    .map((c) => `Category:${c["*"]}`);
  const candidateCount = await scanWikiCategories(queue, input);
  review(catalog, "wiki_metadata_extractor_requires_verified_schema", {
    projectId: project.id,
  });
  progress[project.id] = {
    status: "requires_schema_review",
    categories: categories.length,
    candidatePages: candidateCount,
  };
  // No page bodies are fetched: they may include lyrics. A verified metadata-only endpoint is required.
  await save();
}
export async function collect({
  out = "outputs/song-metadata",
  limit = Infinity,
  ttl = 86400000,
  refresh = false,
} = {}) {
  out = resolve(out);
  await mkdir(out, { recursive: true });
  const catalog = await readJson(join(out, "catalog.json"), emptyCatalog());
  const checkpoint = await readJson<Checkpoint>(join(out, "checkpoint.json"), {
    details: {},
    discs: {},
    wiki: {},
  });
  const http = new HttpClient(join(out, "cache"), { ttl });
  const failures: Fail[] = [];
  const progress: Record<string, Progress> = {};
  const fail = (
    project: (typeof projects)[number],
    stage: string,
    url: string,
    cause: unknown,
  ) => {
    const error = cause as Error & { url?: string; status?: number };
    failures.push({
      projectId: project.id,
      stage,
      url: error.url || url,
      status: error.status ?? null,
      reason: error.message,
      at: new Date().toISOString(),
    });
  };
  const save = async () => {
    await atomicJson(join(out, "catalog.json"), catalog);
    await atomicJson(join(out, "checkpoint.json"), checkpoint);
    const currentReport = report(catalog, failures, progress);
    await atomicJson(join(out, "report.json"), currentReport);
    await writeFile(join(out, "REPORT.md"), formatReport(currentReport));
    await atomicJson(join(out, "http-events.json"), http.events);
  };
  for (const project of projects) {
    progress[project.id] = { status: "verifying" };
    try {
      await http.verifyPolicy(project.origin);
      if (project.id !== "idolmaster") {
        await scanWiki(
          { http, project, out, checkpoint, save },
          catalog,
          progress,
        );
        continue;
      }
      await scanFujiCatalog({
        project,
        http,
        catalog,
        out,
        checkpoint,
        progress: progress[project.id],
        ttl,
        refresh,
        limit,
        save,
        fail: (stage, url, error) => fail(project, stage, url, error),
        hasFailure: () => failures.some((f) => f.projectId === project.id),
      });
    } catch (error) {
      fail(project, "verification_or_directory", project.api, error);
      progress[project.id].status = "failed";
    }
    await save();
  }
  // Keep all previous run reports, including failures subsequently recovered.
  await atomicJson(
    join(out, `report-${Date.now()}.json`),
    report(catalog, failures, progress),
  );
  return report(catalog, failures, progress);
}

export async function main(args: readonly string[]) {
  const value = (name: string) =>
    args
      .find((a) => a.startsWith(`--${name}=`))
      ?.split("=")
      .slice(1)
      .join("=");
  const rawLimit = value("limit");
  const rawTtl = value("ttl-hours");
  if (
    rawLimit !== undefined &&
    (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1)
  )
    throw new Error("limit must be a positive integer");
  if (
    rawTtl !== undefined &&
    (!Number.isFinite(Number(rawTtl)) || Number(rawTtl) < 0)
  )
    throw new Error("ttl-hours must be non-negative");
  const result = await collect({
    out: value("out"),
    limit: rawLimit ? Number(rawLimit) : Infinity,
    ttl: rawTtl !== undefined ? Number(rawTtl) * 3600000 : 86400000,
    refresh: args.includes("--refresh"),
  });
  console.log(
    JSON.stringify(
      {
        projects: result.projects,
        progress: result.progress,
        failures: result.failures,
        pendingReviews: result.pendingReviews,
        report: resolve(value("out") || "outputs/song-metadata", "REPORT.md"),
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
