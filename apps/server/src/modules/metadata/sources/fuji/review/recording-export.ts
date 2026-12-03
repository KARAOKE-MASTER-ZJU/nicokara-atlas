import { mkdir, readdir, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { addTrack } from "@/modules/metadata/sources/fuji/catalog.js";
import type {
  Cached,
  Credit,
  DirectoryRow,
  FujiEndpoint,
  FujiId,
  MusicDetail,
  ResponseData,
  Taxonomy,
} from "@/modules/metadata/sources/fuji/types.js";
import type { Candidate, Issue } from "./recording-selection.js";
import type { LibraryData } from "@/modules/library/model.js";
import { FujiClient, apiUrl } from "@/modules/metadata/sources/fuji/client.js";
import { discCandidates, selectSong } from "./recording-selection.js";
import {
  atomicJson,
  readJson,
} from "@/modules/metadata/collection/snapshot-files.js";
import {
  idolmasterProject,
  sourceRef,
  emptyCatalog,
} from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";
import { validateCatalog } from "@/modules/metadata/catalog.js";
import { previewLibrary } from "@/modules/metadata/reconcile/preview-library.js";
import { validateLibrary } from "@/modules/library/model.js";

interface Failure {
  url: string;
  reason: string;
  status: number | null;
  at: string;
}

async function openReview(args: readonly string[]) {
  const val = (name: string, fallback: string) =>
    args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ??
    fallback;
  const out = resolve(val("out", "outputs/idolmaster-originals"));
  await mkdir(out, { recursive: true });
  const client = new FujiClient(out, {
    delay: Number(val("interval-ms", "1000")),
    offline: args.includes("--offline"),
    ttl: Number(val("ttl-hours", "168")) * 3600000,
  });
  if (await readJson(join(out, "STOP.json"), null))
    client.blocked = !args.includes("--retry-access");
  const failures = await readJson<Record<string, Failure>>(
    join(out, "failures.json"),
    {},
  );
  const retry = args.includes("--retry-failures");
  function request(
    kind: "list",
    id: "music",
    cacheOnly?: boolean,
  ): Promise<Cached<DirectoryRow[]> | null>;
  function request(
    kind: "list",
    id: "disc",
    cacheOnly?: boolean,
  ): Promise<Cached<Credit[]> | null>;
  function request<K extends "tax" | "music">(
    kind: K,
    id: FujiId,
    cacheOnly?: boolean,
  ): Promise<Cached<ResponseData[K]> | null>;
  async function request(kind: FujiEndpoint, id: FujiId, cacheOnly = false) {
    const k = `${kind}-${id}`;
    try {
      if (failures[k] && !retry)
        return await client.get(kind, id, { cacheOnly: true });
      const r = await client.get(kind, id, { cacheOnly });
      if (r) delete failures[k];
      return r;
    } catch (e) {
      failures[k] = {
        url: apiUrl(kind, id),
        reason: (e as Error).message,
        status: (e as { status?: number }).status ?? null,
        at: new Date().toISOString(),
      };
      await atomicJson(join(out, "failures.json"), failures);
      return null;
    }
  }
  const checkpoint = async (stage: string, processed: number) =>
    atomicJson(join(out, "checkpoint.json"), {
      stage,
      processed,
      at: new Date().toISOString(),
      stats: client.stats,
      failures: Object.keys(failures).length,
    });
  return {
    out,
    client,
    request,
    failures,
    retry,
    checkpoint,
    libraryFile: resolve(
      val("library", "tests/fixtures/published-library.json"),
    ),
  };
}

type Review = Awaited<ReturnType<typeof openReview>>;
type DiscCache = Map<string, Cached<Taxonomy>>;

async function loadDirectories({ out, request, retry, failures }: Review) {
  const listing = await request("list", "music");
  if (!listing)
    throw new Error("Music directory unavailable; see failures.json");
  // Previous diagnostic calls are retained and do not repeat on a normal resume.
  const invalid = await readJson<Pick<Failure, "url" | "status"> | null>(
    join(out, "raw", "list-disc-invalid.json"),
    null,
  );
  if (invalid && !retry)
    failures["list-disc"] ??= {
      url: invalid.url,
      status: invalid.status,
      reason: "previous_empty_response",
      at: new Date().toISOString(),
    };
  const discs = await request("list", "disc");
  const rows = listing.data.filter((r) => r.music_type !== "cover");
  return { listing, discs, rows };
}

async function readCachedRecordings(
  review: Review,
  directory: Awaited<ReturnType<typeof loadDirectories>>,
) {
  const { client, request, checkpoint } = review;
  const { discs, rows } = directory;
  const details = new Map<string, Cached<MusicDetail>>();
  const discMap = new Map<string, Cached<Taxonomy>>();
  const catalogDiscIds = new Set(
    discs?.data.map((d) => String(d.tax_id)) ?? [],
  );
  // Reuse raw music responses for associations before estimating remaining network cost.
  for (const [i, row] of rows.entries()) {
    const r = await request("music", row.song_id, true);
    if (r) details.set(String(row.song_id), r);
    if (i % 200 === 0) {
      console.log(`cached associations ${i}/${rows.length}`);
      await checkpoint("cached_associations", i);
    }
  }
  const refs = new Set(
    [...details.values()].flatMap((r) =>
      (r.data.disc ?? []).map((d) => String(d.tax_id)),
    ),
  );
  const known = new Set([...catalogDiscIds, ...refs]);
  // Cached samples are part of the eventual data set; no new probes are necessary.
  const legacy = await readdir(resolve("outputs/idolmaster-full")).catch(
    () => [],
  );
  for (const f of legacy.filter((f) => /^disc-\d+\.json$/.test(f)))
    known.add(f.match(/\d+/)![0]);
  for (const id of known) {
    const r = await request("tax", id, true);
    if (r) discMap.set(id, r);
  }
  if (!discMap.size && discs)
    for (const id of [...known].slice(0, 3)) {
      if (client.blocked) break;
      const r = await request("tax", id);
      if (r) discMap.set(id, r);
    }
  return { details, discMap, catalogDiscIds, refs, known };
}

type Directories = Awaited<ReturnType<typeof loadDirectories>>;
type Recordings = Awaited<ReturnType<typeof readCachedRecordings>>;
function estimateRequests(
  review: Review,
  directory: Directories,
  recordings: Recordings,
) {
  const { retry, failures } = review;
  const { discs, rows, listing } = directory;
  const { details, discMap, known, refs } = recordings;
  const samples = [...discMap.values()].slice(0, 6).map((r) => {
    const { candidates, issues } = discCandidates(r.data);
    return {
      taxId: r.data.tax_id,
      setlist: r.data.setlist,
      rows: (r.data.song ?? r.data.music)!.length,
      candidates: candidates.length,
      issues: issues.length,
    };
  });
  const missingMusic = rows.length - details.size;
  const sampleYield = samples.length
    ? samples.reduce((n, s) => n + s.candidates, 0) / samples.length
    : 0;
  const missingKnownIds = [...known].filter((id) => !discMap.has(id));
  const discRemaining = missingKnownIds.filter(
    (id) => retry || !failures[`tax-${id}`],
  ).length;
  // Conservative planning estimate: half of sample candidate rows may overlap or remain unresolved.
  const estimatedDiscSupplement = Math.max(
    0,
    missingMusic - Math.floor((discs?.data.length ?? 0) * sampleYield * 0.5),
  );
  const associationRatio = details.size ? refs.size / details.size : 1;
  const estimatedMusicRoute =
    missingMusic +
    Math.ceil(missingMusic * associationRatio) +
    [...refs].filter((id) => !discMap.has(id)).length;
  const musicFirst =
    Boolean(discs) &&
    discRemaining + estimatedDiscSupplement > estimatedMusicRoute;
  const plan = {
    musicDirectory: listing.data.length,
    discDirectory: discs?.data.length ?? null,
    cachedMusic: details.size,
    cachedDiscs: discMap.size,
    missingKnownDiscs: missingKnownIds.length,
    eligibleMissingDiscRequests: discRemaining,
    skippedRecordedDiscFailures: missingKnownIds.length - discRemaining,
    missingMusic: rows.length - details.size,
    samples,
    strategy: discs
      ? musicFirst
        ? "music_associations_then_needed_discs"
        : "disc_batch_then_missing_music"
      : "cached_music_associations_then_missing_discs",
    rationale: discs
      ? musicFirst
        ? "sample yield is insufficient and association route has lower estimated cost"
        : "disc batches have lower estimated cost"
      : "disc directory returned empty; cached song associations supply disc IDs without fresh music traversal",
    costEstimate: {
      discRoute: discRemaining + estimatedDiscSupplement,
      musicRoute: estimatedMusicRoute,
      musicThenDiscWithoutCache: rows.length + known.size,
    },
    assumptions: { sampleYield, overlapDiscount: 0.5, associationRatio },
    scope: "estimates exclude retries; actual coverage may differ",
  };
  return { plan, musicFirst };
}

async function fetchPlannedRecordings(
  review: Review,
  directory: Directories,
  recordings: Recordings,
  musicFirst: boolean,
) {
  const { client, request, checkpoint } = review;
  const { rows } = directory;
  const { details, refs, known, discMap } = recordings;
  if (musicFirst) {
    for (const row of rows.filter((r) => !details.has(String(r.song_id)))) {
      if (client.blocked) break;
      const r = await request("music", row.song_id);
      if (r) {
        details.set(String(row.song_id), r);
        for (const d of r.data.disc ?? []) refs.add(String(d.tax_id));
      }
    }
  }
  for (const [i, id] of [...(musicFirst ? refs : known)]
    .filter((id) => !discMap.has(id))
    .entries()) {
    if (client.blocked) break;
    const r = await request("tax", id);
    if (r) discMap.set(id, r);
    await checkpoint("missing_discs", i + 1);
    if (i % 10 === 0)
      console.log(
        `missing discs ${i + 1}; calls=${JSON.stringify(client.stats.calls)}`,
      );
  }
}

async function fillMissingDetails(
  review: Review,
  directory: Directories,
  recordings: Recordings,
) {
  const { client, request } = review;
  const { rows, discs } = directory;
  const { details, discMap, catalogDiscIds } = recordings;
  // Only absent details need network calls; cached summaries are not used to construct a lineup.
  for (const row of rows.filter((r) => !details.has(String(r.song_id)))) {
    if (client.blocked) break;
    const directoryComplete =
      Boolean(discs) && [...catalogDiscIds].every((id) => discMap.has(id));
    const candidates = [];
    const issues = [];
    for (const d of discMap.values()) {
      const extracted = discCandidates(d.data);
      candidates.push(
        ...extracted.candidates.filter((c) => c.songId === String(row.song_id)),
      );
      issues.push(
        ...extracted.issues.filter((c) => c.songId === String(row.song_id)),
      );
    }
    if (
      hasRecording(
        selectSong(row, null, candidates, issues, { directoryComplete }),
      )
    )
      continue;
    const r = await request("music", row.song_id);
    if (!r) continue;
    details.set(String(row.song_id), r);
    for (const d of r.data.disc ?? []) {
      const id = String(d.tax_id);
      if (!discMap.has(id)) {
        const response = await request("tax", id);
        if (response) discMap.set(id, response);
      }
    }
  }
}

function indexDiscCredits(discMap: DiscCache) {
  const candidateMap = new Map<string, Candidate[]>();
  const issueMap = new Map<string, Issue[]>();
  for (const r of discMap.values()) {
    const extracted = discCandidates(r.data);
    function indexRows<T extends Candidate>(rows: T[], map: Map<string, T[]>) {
      for (const c of rows) {
        c.collectedAt = r.collectedAt;
        if (!map.has(c.songId)) map.set(c.songId, []);
        map.get(c.songId)!.push(c);
      }
    }
    indexRows(extracted.candidates, candidateMap);
    indexRows(extracted.issues, issueMap);
  }
  return { candidateMap, issueMap };
}

type Decision = ReturnType<typeof selectSong>;
function hasRecording<T extends Decision>(
  decision: T,
): decision is Extract<T, { selected: Candidate }> {
  return "selected" in decision && Boolean(decision.selected);
}

function exportRecording(
  row: DirectoryRow,
  result: Extract<Decision, { selected: Candidate }>,
) {
  const c = result.selected;
  const id = String(row.song_id);
  return {
    sourceSongId: id,
    title: row.name,
    performerNames: c.units.length
      ? c.units.map((u) => u.name)
      : c.members.map((p) => p.name),
    actualMembers: c.members.map((p) => ({
      sourceMemberId: String(p.tax_id),
      name: p.name,
      cv: p.cv || null,
      production: p.production || null,
    })),
    actualMemberCount: c.members.length,
    series: row.music_type,
    selectedVersion: {
      sourceVersionId: null,
      localKey: c.localKey,
      keyType: "local_disc_row_locator",
      discId: c.discId,
      discName: c.discName,
      trackIndex: c.trackIndex,
      rowName: c.rowName,
      flags: c.flags,
      equivalentLocators: result.equivalentLocators,
    },
    sourceUrl: row.link,
    versionSourceUrl: c.url,
    releaseDate: c.date,
    selectionBasis: result.basis,
    coverage: result.coverage,
    collectedAt: c.collectedAt,
  };
}

function evaluateRecordings(directory: Directories, recordings: Recordings) {
  const { listing, discs } = directory;
  const { details, discMap, catalogDiscIds } = recordings;
  const { candidateMap, issueMap } = indexDiscCredits(discMap);
  const selected = [];
  const pending = [];
  const excluded = [];
  const evaluations = [];
  for (const row of listing.data) {
    const id = String(row.song_id);
    const detail = details.get(id)?.data;
    const missingDiscs = (detail?.disc ?? [])
      .map((d) => String(d.tax_id))
      .filter((d) => !discMap.has(d));
    const unmatchedDiscs = (detail?.disc ?? [])
      .map((d) => String(d.tax_id))
      .filter(
        (d) =>
          discMap.has(d) &&
          !(discMap.get(d)!.data.song ?? discMap.get(d)!.data.music)!.some(
            (r) => String(r.song_id) === id,
          ),
      );
    const result = selectSong(
      row,
      detail,
      candidateMap.get(id) ?? [],
      issueMap.get(id) ?? [],
      {
        missingDiscs,
        unmatchedDiscs,
        directoryComplete:
          Boolean(discs) &&
          catalogDiscIds.size > 0 &&
          [...catalogDiscIds].every((d) => discMap.has(d)),
      },
    );
    evaluations.push({ songId: id, title: row.name, ...result });
    if ("excluded" in result) {
      excluded.push({ songId: id, title: row.name, reason: result.excluded });
      continue;
    }
    if (!hasRecording(result)) {
      pending.push({
        songId: id,
        title: row.name,
        sourceUrl: row.link,
        ...result,
      });
      continue;
    }
    selected.push(exportRecording(row, result));
  }
  return { selected, pending, excluded, evaluations };
}

type Evaluation = ReturnType<typeof evaluateRecordings>;
function recordingCatalog(
  listing: Cached<DirectoryRow[]>,
  { selected, evaluations }: Evaluation,
) {
  const catalog = emptyCatalog();
  catalog.projects = [idolmasterProject];
  for (const s of selected) {
    const row = listing.data.find((r) => String(r.song_id) === s.sourceSongId)!;
    const track = addTrack(
      catalog,
      idolmasterProject,
      row,
      listing.collectedAt,
    );
    track.songType = "original";
    Object.assign(track, { selection: s });
    // The first directory observation owns this ID; a later conflicting row
    // cannot turn an unresolved recording into a confirmed one.
    const first = evaluations.find((item) => item.songId === s.sourceSongId);
    if (!first || !hasRecording(first))
      throw Error("Conflicting Fuji recording selection: " + s.sourceSongId);
    const c = first.selected;
    const credits = c.units.length ? c.units : c.members;
    const add = (p: Credit) => {
      const id = `fujiwarahaji:${p.type}:${p.tax_id}`;
      if (!catalog.performers.some((x) => x.id === id))
        catalog.performers.push({
          id,
          projectId: "idolmaster",
          name: p.name,
          kind: p.type === "unit" ? ("group" as const) : ("person" as const),
          cv: p.cv ?? null,
          source: sourceRef(
            idolmasterProject,
            `${p.type}:${p.tax_id}`,
            p.link,
            c.collectedAt!,
          ),
        });
      return id;
    };
    const version = {
      id: `metadata:${key("fuji-strict", s.sourceSongId, c.localKey)}`,
      trackId: track.id,
      projectId: "idolmaster",
      performerIds: credits.map(add),
      vocalistIds: c.members.map(add),
      songType: "original" as const,
      variant: [],
      selection: s,
      sources: [
        sourceRef(idolmasterProject, c.localKey, c.url, c.collectedAt!),
      ],
    };
    catalog.versions.push(version);
  }
  validateCatalog(catalog);
  return catalog;
}

async function writeEvaluation(
  review: Review,
  catalog: ReturnType<typeof recordingCatalog>,
  evaluation: Evaluation,
) {
  const { out, failures } = review;
  const { selected, pending, excluded, evaluations } = evaluation;
  await atomicJson(join(out, "import.json"), {
    source: "アイマス楽曲DB ふじわらはじめ",
    license: "CC BY-NC 4.0",
    songs: selected,
  });
  await atomicJson(join(out, "catalog.json"), catalog);
  await atomicJson(join(out, "pending-review.json"), pending);
  await atomicJson(join(out, "candidates.json"), evaluations);
  await atomicJson(join(out, "excluded.json"), excluded);
  await atomicJson(join(out, "failures.json"), failures);
}

async function writeLibraryPreview(
  review: Review,
  catalog: ReturnType<typeof recordingCatalog>,
  selected: Evaluation["selected"],
) {
  const { out } = review;
  // A concrete local website preview exercises the existing Track/Version/Tag adapter.
  const fixture = await readJson<LibraryData | null>(review.libraryFile, null);
  let previewStats = null;
  if (fixture) {
    const preview = previewLibrary(catalog, fixture);
    const previousTracks = new Set(fixture.tracks.map((t) => t.id));
    const previousVersions = new Set(fixture.versions.map((v) => v.id));
    for (const track of preview.library.tracks.filter(
      (t) => !previousTracks.has(t.id),
    )) {
      const s = selected.find(
        (item) => track.id === `fujiwarahaji:music:${item.sourceSongId}`,
      );
      if (!s) continue;
      track.note = `来源：アイマス楽曲DB ふじわらはじめ ${s.sourceUrl}\nCC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n经结构化整理；来源歌曲ID ${s.sourceSongId}；系列 ${s.series}`;
    }
    for (const version of preview.library.versions.filter(
      (v) => !previousVersions.has(v.id),
    )) {
      const s = selected.find(
        (item) =>
          version.id ===
          `metadata:${key("fuji-strict", item.sourceSongId, item.selectedVersion.localKey)}`,
      );
      if (!s) continue;
      version.displayName = s.performerNames.join(" × ");
      version.note = `实际成员（${s.actualMemberCount}人）：${s.actualMembers.map((p) => p.name + (p.cv ? `（CV：${p.cv}）` : "")).join("、")}\n版本本地定位：${s.selectedVersion.localKey}\n来源：${s.versionSourceUrl}；CC BY-NC 4.0`;
    }
    validateLibrary(preview.library);
    previewStats = {
      addedTracks: preview.library.tracks.length - fixture.tracks.length,
      addedVersions: preview.library.versions.length - fixture.versions.length,
      conflicts: preview.reviews.length,
      validated: true,
    };
    await atomicJson(join(out, "library-preview.json"), preview);
  }
  return previewStats;
}

async function readRequestTotals(out: string) {
  const events = (
    await readFile(join(out, "http-events.jsonl"), "utf8").catch(() => "")
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((x) => JSON.parse(x));
  const cumulativeCalls: Record<string, number> = { list: 0, tax: 0, music: 0 };
  const cumulativeAttempts: Record<string, number> = {
    list: 0,
    tax: 0,
    music: 0,
  };
  for (const e of events) {
    const kind = new URL(e.url).pathname.split("/").at(-1)!;
    if (!e.error) cumulativeCalls[kind]++;
    if (!e.error || e.status === null) cumulativeAttempts[kind]++;
  }
  return { cumulativeCalls, cumulativeAttempts };
}

async function finishReview(
  review: Review,
  directory: Directories,
  recordings: Recordings,
  evaluation: Evaluation,
  plan: ReturnType<typeof estimateRequests>["plan"],
  previewStats: Awaited<ReturnType<typeof writeLibraryPreview>>,
) {
  const { out, client, checkpoint, failures } = review;
  const { listing, discs } = directory;
  const { discMap } = recordings;
  const { selected, pending, excluded, evaluations } = evaluation;
  const { cumulativeCalls, cumulativeAttempts } = await readRequestTotals(out);
  const report = {
    at: new Date().toISOString(),
    status: client.blocked
      ? "stopped_access"
      : Object.keys(failures).length
        ? "complete_with_failures"
        : "complete",
    calls: client.stats.calls,
    cacheHits: client.stats.cacheHits,
    deduplicated: client.stats.deduplicated,
    cumulativeHttpResponses: cumulativeCalls,
    cumulativeRequestAttempts: cumulativeAttempts,
    directorySongs: listing.data.length,
    directoryDiscs: discs?.data.length ?? null,
    selected: selected.length,
    excludedCover: excluded.length,
    mergedVersions: evaluations
      .filter(hasRecording)
      .reduce((n, x) => n + Math.max(0, x.candidateCount - 1), 0),
    pending: pending.length,
    cachedDiscResponses: discMap.size,
    failures: Object.keys(failures).length,
    plan,
    websitePreview: previewStats,
    limitations: [
      "Only source-listed song IDs and disc associations; not absolute project completeness",
      "Unit roster alone is insufficient",
      "orig is auxiliary; absence does not prove cover",
      "Unresolved members/original status/maximum/tiebreak remain pending",
      "No live/lyrics/movie/idol/cv/unit requests",
    ],
    attribution: {
      name: "アイマス楽曲DB ふじわらはじめ",
      url: "https://fujiwarahaji.me/",
      documentation: "https://api.fujiwarahaji.me/doc/v4",
      license: "CC BY-NC 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-nc/4.0/",
      changes: "结构化整理、版本筛选；保留原文",
    },
  };
  await atomicJson(join(out, "report.json"), report);
  await atomicJson(join(out, `report-${Date.now()}.json`), report);
  await writeFile(
    join(out, "SOURCE.md"),
    "来源：アイマス楽曲DB ふじわらはじめ https://fujiwarahaji.me/\nAPI文档：https://api.fujiwarahaji.me/doc/v4\n许可：CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n变更：结构化整理、按歌曲ID筛选原唱；待核验条目不入库。展示这些数据时保留来源署名和许可链接。\n",
  );
  await writeFile(
    join(out, "REPORT.md"),
    `# 偶像大师严格导入\n\n目录 ${report.directorySongs} 首；保留 ${report.selected}；排除 cover ${report.excludedCover}；合并候选版本 ${report.mergedVersions}；待核验 ${report.pending}。\n\n当次 HTTP 调用：${JSON.stringify(report.calls)}；缓存命中：${JSON.stringify(report.cacheHits)}。累计请求尝试：${JSON.stringify(cumulativeAttempts)}；累计收到 HTTP 响应：${JSON.stringify(cumulativeCalls)}。\n\n策略：${plan.strategy}。${plan.rationale}。歌曲目录一次复用，不按品牌重复获取；唱片逐轨批量按 song_id 聚合，详情只补缺，成员/组合/CV直接复用。计划、样本及成本估算见 plan.json。\n\n待核验没有删除或选版；候选、问题与缺失唱片见 pending-review.json。目录接口为空不视作零张唱片。仅声明已读来源目录和关联唱片范围；无法证明全部游戏/数字发行版本及全企划绝对完整。发行日期缺失不补查，无法确定正式完整版或原始发行的并列候选待核验。\n\n原始成功响应位于 raw/；未知组合名单不展开；未访问演唱会、歌词、视频、角色、声优或组合接口。入库文件 import.json，项目适配 catalog.json，网页适配预览 library-preview.json；没有执行远程数据库写入或发布。\n\n来源和许可见 SOURCE.md。\n`,
  );
  await checkpoint("complete", listing.data.length);
  console.log(JSON.stringify({ ...report, plan: undefined }, null, 2));
  return report;
}

export async function main(args: readonly string[]) {
  const review = await openReview(args);
  const directories = await loadDirectories(review);
  const recordings = await readCachedRecordings(review, directories);
  const { plan, musicFirst } = estimateRequests(
    review,
    directories,
    recordings,
  );
  await atomicJson(join(review.out, "plan.json"), plan);
  console.log(JSON.stringify(plan));
  await fetchPlannedRecordings(review, directories, recordings, musicFirst);
  await fillMissingDetails(review, directories, recordings);
  const evaluation = evaluateRecordings(directories, recordings);
  const catalog = recordingCatalog(directories.listing, evaluation);
  await writeEvaluation(review, catalog, evaluation);
  const preview = await writeLibraryPreview(
    review,
    catalog,
    evaluation.selected,
  );
  return finishReview(
    review,
    directories,
    recordings,
    evaluation,
    plan,
    preview,
  );
}

if (import.meta.main) await main(process.argv.slice(2));
