import fs from "node:fs/promises";
import { resolve, join } from "node:path";
import type {
  Cached,
  Credit,
  DirectoryRow,
  MusicDetail,
  Taxonomy,
} from "@/modules/metadata/sources/fuji/types.js";
import type { Candidate } from "./recording-selection.js";
import { discCandidates, flags } from "./recording-selection.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";

interface Entry {
  songId: string;
  discId: string;
  discName: string;
  sourceUrl: string;
  sourceApi: string;
  localKey: string;
  sourceVersionId: null;
  setlist: boolean;
  flags: string[];
  units: Credit[];
  members: Credit[];
  memberText: string;
  songText: string;
  date: string | null;
  actualCandidates: Candidate[];
  collectedAt: string;
}
interface MembershipSource {
  members: Credit[];
  url: string;
  key?: string;
  scope: string;
}

const labels: Record<string, string> = {
  cg: "シンデレラガールズ",
  ml: "ミリオンライブ！",
  sc: "シャイニーカラーズ",
  gakuen: "学園アイドルマスター",
  as: "765AS",
  "876": "876",
  sidem: "SideM",
  joint: "合同",
};
async function readSnapshot<T>(raw: string, name: string): Promise<Cached<T>> {
  return JSON.parse(await fs.readFile(join(raw, name), "utf8"));
}
function reviewDirectory(rows: DirectoryRow[]) {
  const lowest = new Map<string, DirectoryRow>();
  for (const row of rows.filter((r) => Object.hasOwn(labels, r.music_type)))
    if (
      !lowest.has(row.name) ||
      Number(row.song_id) < Number(lowest.get(row.name)!.song_id)
    )
      lowest.set(row.name, row);
  return rows.filter((row) => lowest.get(row.name) === row);
}

async function indexDiscArchive(raw: string) {
  const discs: Cached<Taxonomy>[] = [];
  const credits = new Map<string, Entry[]>();
  const unitRosters = new Map<string, Set<string>>();
  const membershipEvidence = [];
  for (const f of (await fs.readdir(raw)).filter((f) =>
    /^tax-\d+\.json$/.test(f),
  )) {
    const r = await readSnapshot<Taxonomy>(raw, f);
    const d = r.data;
    if (d.type !== "disc") continue;
    discs.push(r);
    const precise = discCandidates(d).candidates;
    for (const [index, track] of (d.song ?? d.music ?? []).entries()) {
      if (track.song_id == null || flags(track.flag).includes("offvocal"))
        continue;
      const id = String(track.song_id);
      const units = Array.isArray(track.unit) ? track.unit : [];
      const members = Array.isArray(track.member) ? track.member : [];
      const entry: Entry = {
        songId: id,
        discId: String(d.tax_id),
        discName: d.name,
        sourceUrl: d.link,
        sourceApi: r.url,
        localKey: `local:disc:${d.tax_id}:row:${index}`,
        sourceVersionId: null,
        setlist: d.setlist === true,
        flags: flags(track.flag),
        units,
        members,
        memberText: track.member_text ?? "",
        songText: track.song_text ?? "",
        date: d.date ?? null,
        actualCandidates: precise.filter(
          (c) =>
            c.localKey === `local:disc:${d.tax_id}:row:${index}` ||
            c.localKey.startsWith(`local:disc:${d.tax_id}:row:${index}:solo:`),
        ),
        collectedAt: r.collectedAt,
      };
      if (!credits.has(id)) credits.set(id, []);
      credits.get(id)!.push(entry);
      for (const unit of units)
        if (
          ["765PRO ALLSTARS", "765 MILLION ALLSTARS"].includes(unit.name) &&
          Array.isArray(unit.member)
        ) {
          if (!unitRosters.has(unit.name))
            unitRosters.set(unit.name, new Set());
          for (const member of unit.member)
            unitRosters.get(unit.name)!.add(String(member.tax_id));
          membershipEvidence.push({
            unit: unit.name,
            unitId: unit.tax_id,
            memberIds: unit.member.map((p) => String(p.tax_id)),
            sourceUrl: d.link,
            sourceApi: r.url,
            localKey: entry.localKey,
          });
        }
    }
  }
  const as = unitRosters.get("765PRO ALLSTARS") ?? new Set<string>();
  const millions = unitRosters.get("765 MILLION ALLSTARS") ?? new Set<string>();
  return { discs, credits, as, millions, membershipEvidence };
}

type DiscArchive = Awaited<ReturnType<typeof indexDiscArchive>>;
function memberSeries(p: Credit, { as, millions }: DiscArchive) {
  const id = String(p.tax_id);
  if (p.production === "765")
    return as.has(id) ? "765AS" : millions.has(id) ? "ミリオンライブ！" : null;
  const series: Record<string, string> = {
    cg: "シンデレラガールズ",
    sc: "シャイニーカラーズ",
    "315": "SideM",
    hatsuboshi: "学園アイドルマスター",
    gakuen: "学園アイドルマスター",
  };
  return series[p.production ?? ""] ?? null;
}
const signature = (c: Entry) =>
  JSON.stringify({
    units: c.units.map((u) => String(u.tax_id)).sort(),
    members: c.members.map((p) => [String(p.tax_id), p.solo === true]).sort(),
    text: c.memberText,
    songText: c.songText,
  });
const people = (c: Entry) => [
  ...c.members,
  ...c.units.flatMap((u) => (Array.isArray(u.member) ? u.member : [])),
];
function projectEvidence(
  archive: DiscArchive,
  entries: Entry[],
  aggregate: MembershipSource[] = [],
) {
  const series = new Map<string, Record<string, unknown>[]>();
  const unmapped = new Map<string, { memberName: string; reason: string }>();
  for (const entry of [
    ...entries.map((c) => ({
      members: people(c),
      url: c.sourceUrl,
      key: c.localKey,
      scope: c.setlist
        ? "disc_track_or_named_unit_membership"
        : "unordered_disc_association",
    })),
    ...aggregate,
  ]) {
    for (const person of entry.members) {
      const project = memberSeries(person, archive);
      const evidence = {
        memberId: String(person.tax_id),
        memberName: person.name,
        production: person.production,
        url: entry.url,
        localKey: entry.key ?? null,
        scope: entry.scope,
      };
      if (project) {
        if (!series.has(project)) series.set(project, []);
        series.get(project)!.push(evidence);
      } else if (person.name)
        unmapped.set(String(person.tax_id), {
          ...evidence,
          reason:
            "Source production does not identify one of the requested series",
        });
    }
    // The source explicitly names the external collaboration partner; do not invent its sub-series.
    const d = entries.find((c) => c.sourceUrl === entry.url);
    if (
      d?.discName.includes("アイドルマスター★♥ラブライブ！") &&
      entry.members.some((p) => p.production === "other")
    )
      series.set("ラブライブ！", [
        {
          url: entry.url,
          scope: "source_named_external_collaboration",
          note: "Detailed Love Live sub-series not inferred",
        },
      ]);
  }
  return {
    series: [...series.keys()],
    evidence: Object.fromEntries(series),
    unmapped: [...unmapped.values()],
  };
}
function originalCandidates(all: Entry[]) {
  const marked = all.filter(
    (c) =>
      c.setlist &&
      c.flags.includes("orig") &&
      !c.memberText &&
      !c.songText &&
      (c.units.length || c.members.length),
  );
  const variants = new Map<string, Entry & { equivalentLocators: string[] }>();
  for (const c of marked) {
    const k = signature(c);
    if (!variants.has(k)) variants.set(k, { ...c, equivalentLocators: [] });
    variants.get(k)!.equivalentLocators.push(c.localKey);
  }
  return { marked, candidates: [...variants.values()] };
}

async function describeCredits(
  row: DirectoryRow,
  raw: string,
  archive: DiscArchive,
  knownDiscs: Set<string>,
) {
  const { credits } = archive;
  const id = String(row.song_id);
  const response = await readSnapshot<MusicDetail>(
    raw,
    `music-${id}.json`,
  ).catch(() => null);
  const detail = response?.data;
  const all = credits.get(id) ?? [];
  const { marked, candidates } = originalCandidates(all);
  const unique = candidates.length === 1 ? candidates[0] : null;
  const names = unique
    ? [...unique.units.map((u) => u.name), ...unique.members.map((p) => p.name)]
    : [];
  const actual =
    unique?.actualCandidates.length === 1
      ? unique.actualCandidates[0].members
      : [];
  const missingDiscs = (detail?.disc ?? [])
    .filter((d) => !knownDiscs.has(String(d.tax_id)))
    .map((d) => String(d.tax_id));
  const aggregate = detail?.member
    ? [
        {
          members: detail.member,
          url: response!.url,
          scope: "song_level_cross_version_association_not_a_recording",
        },
      ]
    : [];
  const joint =
    row.music_type === "joint"
      ? {
          originalMarked: projectEvidence(archive, marked),
          allAssociated: projectEvidence(archive, all, aggregate),
        }
      : null;
  return {
    sourceSongId: id,
    title: row.name,
    musicType: row.music_type,
    series: labels[row.music_type],
    sourceUrl: row.link,
    firstReleaseStatus: "待核验：来源未提供发行时间和首发版本关联",
    firstReleasePerformerNames: [],
    firstReleaseDate: null,
    originalCreditStatus: unique
      ? missingDiscs.length
        ? "已读orig候选名义唯一；存在未取得的关联唱片"
        : "已读orig候选名义唯一（不等于首发证明）"
      : candidates.length
        ? "已读orig候选存在多个不同名义，未选定"
        : "没有足够的原唱标记录音证据",
    sourceOriginalPerformerNames: names,
    sourceOriginalMembers: actual,
    actualMemberCount: actual.length || null,
    originalMemberStatus: unique
      ? actual.length
        ? "逐轨实际成员已确认"
        : "仅有原唱名义，实际版本成员待核验"
      : "待核验",
    originalCandidates: candidates,
    sourceOriginalLocators: unique?.equivalentLocators ?? [],
    missingDiscIds: missingDiscs,
    jointParticipation: joint,
    caution:
      "orig is auxiliary; never interpreted as a chronological first-release flag. Unit roster only supports group membership/project attribution, not actual singer count.",
    attribution: {
      name: "アイマス楽曲DB ふじわらはじめ",
      license: "CC BY-NC 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-nc/4.0/",
    },
  };
}

async function writeReport(
  out: string,
  archive: DiscArchive,
  songs: Awaited<ReturnType<typeof describeCredits>>[],
) {
  const { discs, as, millions, membershipEvidence } = archive;
  const joint = songs.filter((s) => s.musicType === "joint");
  const report = {
    selectionPolicy:
      "Source orig-marked credits as original-singer candidates, explicitly chosen by user; not chronological earliest release",
    songs: songs.length,
    firstReleaseConfirmed: songs.filter(
      (s) => s.firstReleasePerformerNames.length,
    ).length,
    uniqueSourceOriginalCredits: songs.filter(
      (s) => s.sourceOriginalPerformerNames.length,
    ).length,
    sourceOriginalActualMembers: songs.filter(
      (s) => s.actualMemberCount != null,
    ).length,
    multipleOriginalCreditCandidates: songs.filter(
      (s) => s.originalCandidates.length > 1,
    ).length,
    noOriginalCredit: songs.filter((s) => !s.originalCandidates.length).length,
    jointSongs: joint.length,
    jointWithOriginalMarkedSeries: joint.filter(
      (s) => s.jointParticipation!.originalMarked.series.length,
    ).length,
    jointWithAssociatedSeries: joint.filter(
      (s) => s.jointParticipation!.allAssociated.series.length,
    ).length,
    sourceDiscResponses: discs.length,
    sourceDiscResponsesWithDates: discs.filter((r) => r.data.date).length,
    httpCalls: 0,
    notes: [
      "No date or earliest release is inferred from song_id, tax_id, listing order, or orig",
      "Original credit and chronology are separately reported",
      "Joint original-marked project attribution and all-version association remain separate",
    ],
    source: "https://api.fujiwarahaji.me/doc/v4",
  };
  await atomicJson(join(out, "original-credits.json"), { report, songs });
  await atomicJson(join(out, "joint-series.json"), joint);
  await atomicJson(join(out, "series-membership-evidence.json"), {
    asMemberIds: [...as],
    millionMemberIds: [...millions],
    evidence: membershipEvidence,
  });
  await atomicJson(join(out, "original-credits-report.json"), report);
  console.log(JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      joint.map((s) => ({
        id: s.sourceSongId,
        name: s.title,
        original: s.sourceOriginalPerformerNames,
        originalSeries: s.jointParticipation!.originalMarked.series,
        associatedSeries: s.jointParticipation!.allAssociated.series,
        unmapped: s.jointParticipation!.allAssociated.unmapped.map(
          (p) => p.memberName,
        ),
      })),
      null,
      2,
    ),
  );
}

export async function main(_args: readonly string[]) {
  const out = resolve("outputs/idolmaster-originals");
  const raw = join(out, "raw");
  const listing = await readSnapshot<DirectoryRow[]>(raw, "list-music.json");
  const archive = await indexDiscArchive(raw);
  const knownDiscs = new Set(archive.discs.map((r) => String(r.data.tax_id)));
  const songs = [];
  for (const row of reviewDirectory(listing.data))
    songs.push(await describeCredits(row, raw, archive, knownDiscs));
  await writeReport(out, archive, songs);
}

if (import.meta.main) await main(process.argv.slice(2));
