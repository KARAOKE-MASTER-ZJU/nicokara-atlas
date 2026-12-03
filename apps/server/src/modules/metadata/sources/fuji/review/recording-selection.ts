import type {
  Credit,
  RecordingRow,
  DirectoryRow,
  MusicDetail,
  Taxonomy,
} from "@/modules/metadata/sources/fuji/types.js";

export interface Candidate {
  songId: string;
  localKey: string;
  sourceVersionId: null;
  discId: string;
  discName: string;
  trackIndex: number;
  rowName: string;
  url: string;
  flags: string[];
  date: string | null;
  units: Credit[];
  members: Credit[];
  original: boolean | null;
  full: boolean | null;
  collectedAt?: string;
  solo?: boolean;
}
export interface Issue extends Candidate {
  reason: string;
  annotation?: string;
}
const array = <T>(x: T[] | undefined): T[] => (Array.isArray(x) ? x : []);
export const flags = (x: string | string[] | undefined): string[] =>
  Array.isArray(x)
    ? x
    : String(x || "")
        .split(",")
        .filter(Boolean);
const person = (p: Credit) =>
  p?.type === "idol" && p.tax_id != null && Boolean(p.name);
const unique = (xs: Credit[]) => [
  ...new Map(xs.map((x) => [String(x.tax_id), x])).values(),
];
function recordingRow(
  base: Candidate,
  row: RecordingRow,
  ordered: boolean,
): { candidates: Candidate[]; issues: Issue[] } {
  const members = array(row.member);
  const units = array(row.unit);
  const solos = members.filter((member) => member.solo === true);
  const issue = (reason: string, annotation?: string) => ({
    candidates: [],
    issues: [
      annotation ? { ...base, reason, annotation } : { ...base, reason },
    ],
  });
  if (row.member_text || row.song_text)
    return issue(
      "unstructured_track_annotation",
      row.member_text || row.song_text,
    );
  // An unordered disc credits the whole release. Only explicitly marked solos
  // identify performers unambiguously when there is no ordered cast list.
  if (!ordered || solos.length) {
    if (
      !solos.length ||
      solos.length !== members.length ||
      units.length ||
      !members.every(person)
    )
      return issue(ordered ? "mixed_solo_and_ensemble" : "setlist_false");
    return {
      candidates: unique(solos).map((member) => ({
        ...base,
        localKey: base.localKey + ":solo:" + member.tax_id,
        members: [member],
        solo: true,
      })),
      issues: [],
    };
  }
  if (!members.length || !members.every(person))
    return issue(units.length ? "unit_roster_only" : "missing_actual_members");
  const singers = new Set(members.map((member) => String(member.tax_id)));
  if (
    units.some(
      (unit) =>
        !array(unit.member).length ||
        array(unit.member).some(
          (member) => !person(member) || !singers.has(String(member.tax_id)),
        ),
    )
  )
    return issue("unit_actual_members_unconfirmed");
  return {
    candidates: [{ ...base, members: unique(members), solo: false }],
    issues: [],
  };
}
export function discCandidates(disc: Taxonomy) {
  const candidates: Candidate[] = [];
  const issues: Issue[] = [];
  for (const [index, row] of array(disc.song ?? disc.music).entries()) {
    if (row.song_id == null) continue;
    const f = flags(row.flag);
    if (f.includes("offvocal")) continue;
    const base: Candidate = {
      songId: String(row.song_id),
      localKey: `local:disc:${disc.tax_id}:row:${index}`,
      sourceVersionId: null,
      discId: String(disc.tax_id),
      discName: disc.name,
      trackIndex: index,
      rowName: row.name,
      url: disc.link,
      flags: f,
      date: disc.date || null,
      units: array(row.unit),
      members: [],
      original: f.includes("orig") ? true : null,
      full: f.includes("gamever") ? false : null,
    };
    const recording = recordingRow(base, row, disc.setlist === true);
    candidates.push(...recording.candidates);
    issues.push(...recording.issues);
  }
  return { candidates, issues };
}
const roster = (c: Candidate) =>
  c.members
    .map((p) => String(p.tax_id))
    .sort()
    .join(",");
function evaluateOriginals(candidates: Candidate[], aggregate: Credit[]) {
  const originals = new Set(
    candidates.filter((c) => c.original === true).map(roster),
  );
  const originalPeople = new Set(
    candidates
      .filter((c) => c.original === true)
      .flatMap((c) => c.members.map((p) => String(p.tax_id))),
  );
  const sole =
    aggregate.length === 1 && person(aggregate[0])
      ? String(aggregate[0].tax_id)
      : null;
  function basis(candidate: Candidate) {
    if (candidate.original === true)
      return "orig_auxiliary_and_noncover_directory";
    if (originals.has(roster(candidate))) return "matches_orig_actual_roster";
    if (
      candidate.solo &&
      originalPeople.has(String(candidate.members[0].tax_id))
    )
      return "explicit_solo_of_original_member";
    if (
      sole &&
      candidate.members.length === 1 &&
      String(candidate.members[0].tax_id) === sole
    )
      return "recording_and_sole_song_credit";
    return null;
  }
  return candidates.map((candidate) => ({
    ...candidate,
    originalBasis: basis(candidate),
  }));
}
function chooseRecording(
  evaluated: ReturnType<typeof evaluateOriginals>,
  issues: Issue[],
  missingDiscs: string[],
  unmatchedDiscs: string[],
  directoryComplete: boolean,
  detail: MusicDetail | null | undefined,
) {
  const maximum = Math.max(...evaluated.map((c) => c.members.length));
  let best = evaluated.filter((c) => c.members.length === maximum);
  const full = best.filter((c) => c.full === true);
  if (full.length) best = full;
  else if (best.some((c) => c.full === null) && best.length > 1)
    return {
      pending: true,
      reasons: ["full_length_tiebreak_unconfirmed"],
      candidates: evaluated,
      issues,
      missingDiscs,
    };
  const orig = best.filter((c) => c.original === true);
  if (orig.length) best = orig;
  if (best.length > 1) {
    const dated = best.every(
      (c) => c.date && Number.isFinite(Date.parse(c.date)),
    );
    if (dated) {
      const earliest = best.map((c) => c.date).sort()[0];
      best = best.filter((c) => c.date === earliest);
    }
    if (new Set(best.map(roster)).size > 1)
      return {
        pending: true,
        reasons: ["original_release_tiebreak_unconfirmed"],
        candidates: evaluated,
        issues,
        missingDiscs,
      };
  }
  // Equivalent recordings need no invented release order; preserve all equivalent locators.
  best.sort((a, b) => a.localKey.localeCompare(b.localKey));
  return {
    selected: best[0],
    candidates: evaluated,
    issues,
    missingDiscs,
    unmatchedDiscs,
    equivalentLocators: best.map((c) => c.localKey),
    candidateCount: evaluated.length,
    basis: [
      "noncover_source_classification",
      "actual_track_members",
      "all_listed_disc_associations_checked",
      "largest_confirmed_original_roster",
      best[0].originalBasis,
    ],
    coverage: {
      discDirectoryComplete: directoryComplete,
      associatedDiscIds: array(detail?.disc).map((d) => String(d.tax_id)),
      candidateCount: evaluated.length,
      scope: "source-listed recordings; not all project releases",
    },
  };
}
export function selectSong(
  row: DirectoryRow,
  detail: MusicDetail | null | undefined,
  candidates: Candidate[],
  issues: Issue[],
  {
    missingDiscs = [],
    unmatchedDiscs = [],
    directoryComplete = false,
  }: {
    missingDiscs?: string[];
    unmatchedDiscs?: string[];
    directoryComplete?: boolean;
  } = {},
) {
  const reasons = [];
  if (row.music_type === "cover") return { excluded: "cover" };
  if (
    !["cg", "ml", "sc", "as", "joint", "sidem", "gakuen", "876"].includes(
      row.music_type,
    )
  )
    reasons.push("original_classification_unconfirmed");
  const aggregate = array(detail?.member);
  const evaluated = evaluateOriginals(candidates, aggregate);
  if (!detail && !directoryComplete)
    reasons.push("missing_song_detail_for_coverage");
  if (missingDiscs.length) reasons.push("unfetched_associated_discs");
  if (unmatchedDiscs.length) reasons.push("associated_disc_missing_song_row");
  if (!directoryComplete && !detail?.disc)
    reasons.push("disc_directory_and_associations_unavailable");
  if (issues.length) reasons.push("unresolved_recording_rows");
  if (evaluated.some((c) => !c.originalBasis))
    reasons.push("candidate_original_status_unconfirmed");
  const seen = new Set(
    candidates.flatMap((c) => c.members.map((p) => String(p.tax_id))),
  );
  // The union is used only to detect missing participants, never as a choir.
  if (aggregate.some((p) => !person(p) || !seen.has(String(p.tax_id))))
    reasons.push("aggregate_participants_not_covered_by_recordings");
  if (detail?.digital === true)
    reasons.push("digital_version_coverage_unconfirmed");
  if (!evaluated.length) reasons.push("no_confirmed_recording");
  if (reasons.length)
    return {
      pending: true,
      reasons: [...new Set(reasons)],
      candidates: evaluated,
      issues,
      missingDiscs,
      unmatchedDiscs,
    };
  return chooseRecording(
    evaluated,
    issues,
    missingDiscs,
    unmatchedDiscs,
    directoryComplete,
    detail,
  );
}
