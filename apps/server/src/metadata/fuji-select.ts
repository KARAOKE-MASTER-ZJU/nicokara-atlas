import type {
  Credit,
  DirectoryRow,
  MusicDetail,
  Taxonomy,
} from "./fuji-source.js";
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
export function discCandidates(disc: Taxonomy) {
  const candidates: Candidate[] = [],
    issues: Issue[] = [];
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
    const members = array(row.member),
      solos = members.filter((p) => p.solo === true);
    if (row.member_text || row.song_text) {
      issues.push({
        ...base,
        reason: "unstructured_track_annotation",
        annotation: row.member_text || row.song_text,
      });
      continue;
    }
    if (disc.setlist !== true) {
      // Only explicitly separate solos can be resolved in an unordered disc response.
      if (
        members.length &&
        solos.length === members.length &&
        members.every(person) &&
        !array(row.unit).length
      ) {
        for (const p of unique(solos))
          candidates.push({
            ...base,
            localKey: base.localKey + `:solo:${p.tax_id}`,
            members: [p],
            solo: true,
          });
      } else issues.push({ ...base, reason: "setlist_false" });
      continue;
    }
    if (solos.length) {
      if (
        solos.length !== members.length ||
        array(row.unit).length ||
        !members.every(person)
      ) {
        issues.push({ ...base, reason: "mixed_solo_and_ensemble" });
        continue;
      }
      for (const p of unique(solos))
        candidates.push({
          ...base,
          localKey: base.localKey + `:solo:${p.tax_id}`,
          members: [p],
          solo: true,
        });
      continue;
    }
    // Embedded unit.member describes the group's roster; it is not proof of this track's singers.
    if (!members.length || !members.every(person)) {
      issues.push({
        ...base,
        reason: array(row.unit).length
          ? "unit_roster_only"
          : "missing_actual_members",
      });
      continue;
    }
    if (
      array(row.unit).some(
        (u) =>
          !array(u.member).length ||
          array(u.member).some(
            (p) =>
              !person(p) ||
              !members.some((m) => String(m.tax_id) === String(p.tax_id)),
          ),
      )
    ) {
      issues.push({ ...base, reason: "unit_actual_members_unconfirmed" });
      continue;
    }
    candidates.push({ ...base, members: unique(members), solo: false });
  }
  return { candidates, issues };
}
const roster = (c: Candidate) =>
  c.members
    .map((p) => String(p.tax_id))
    .sort()
    .join(",");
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
  const originals = new Set(
    candidates.filter((c) => c.original === true).map(roster),
  );
  const originalPeople = new Set(
    candidates
      .filter((c) => c.original === true)
      .flatMap((c) => c.members.map((p) => String(p.tax_id))),
  );
  const aggregate = array(detail?.member);
  const sole =
    aggregate.length === 1 && person(aggregate[0])
      ? String(aggregate[0].tax_id)
      : null;
  const evaluated = candidates.map((c) => ({
    ...c,
    originalBasis:
      c.original === true
        ? "orig_auxiliary_and_noncover_directory"
        : originals.has(roster(c))
          ? "matches_orig_actual_roster"
          : c.solo && originalPeople.has(String(c.members[0].tax_id))
            ? "explicit_solo_of_original_member"
            : sole &&
                c.members.length === 1 &&
                String(c.members[0].tax_id) === sole
              ? "recording_and_sole_song_credit"
              : null,
  }));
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
