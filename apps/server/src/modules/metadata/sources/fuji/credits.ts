import type { FujiClient } from "./client.js";
import type {
  Cached,
  Credit,
  DirectoryRow,
  Evidence,
  FujiId,
  MusicDetail,
  Overrides,
  SelectedSong,
  Taxonomy,
} from "./types.js";
import { pageUnitIds, readUnitPage, type PageStats } from "./unit-page.js";

type Selection = Pick<
  SelectedSong,
  "members" | "units" | "credits" | "kind" | "sourceUrls"
>;
export type SupplementalEvidence = Map<
  string,
  { songId: FujiId; evidence?: Evidence[] }
>;
const unitRoster = "关联组合成员（非该曲实际阵容）";

function rosterEvidence(unit: Credit, url: string): Evidence {
  return { kind: unitRoster, members: unit.member ?? [], unit, url };
}

export function extractEvidence(response: Cached<Taxonomy>, songId: FujiId) {
  const record = response.data;
  const entries: Evidence[] = [];
  for (const [index, row] of (record.song ?? record.music ?? []).entries()) {
    if (
      String(row.song_id) !== String(songId) ||
      String(row.flag ?? "").includes("offvocal")
    )
      continue;
    const idols = (row.member ?? []).filter((member) => member.type === "idol");
    // Only an ordered setlist attaches these singers to this track. The top-level
    // cast of a concert or disc also includes artists who did not sing this song.
    if (record.setlist === true && idols.length)
      entries.push({
        kind: record.type === "live" ? "现场演唱成员" : "唱片曲目成员",
        members: idols,
        url: response.url,
        localKey: `local:${record.type}:${record.tax_id}:row:${index}`,
      });
    for (const unit of row.unit ?? [])
      entries.push(rosterEvidence(unit, response.url));
  }
  return entries;
}

export function pickCredits(entries: Evidence[]): Selection {
  const direct = entries.filter(
    (entry) => entry.kind !== unitRoster && entry.members.length,
  );
  const chosen = direct.length ? direct : entries;
  const units = new Map<string, Credit>();
  const members = new Map<string, Credit>();
  for (const { unit } of entries)
    if (unit?.name) units.set(String(unit.tax_id ?? unit.name), unit);
  for (const entry of chosen)
    for (const person of entry.members ?? []) {
      if (person.type === "idol" && person.name)
        members.set(String(person.tax_id ?? person.name), person);
    }
  let kind = "缺少成员和组合";
  if (direct.length)
    kind = [...new Set(direct.map((entry) => entry.kind))].join("；");
  else if (members.size) kind = unitRoster;
  else if (units.size) kind = "组合名义（来源member为空）";
  return {
    members: [...members.values()],
    units: [...units.values()],
    credits: members.size ? [...members.values()] : [...units.values()],
    kind,
    sourceUrls: [...new Set(chosen.map((entry) => entry.url))],
  };
}

async function associatedRecordings(
  client: FujiClient,
  row: DirectoryRow,
  detail: MusicDetail,
  known: SupplementalEvidence,
) {
  // Supplemental evidence pins earlier successful probes. Follow only those IDs
  // and the song's own disc/live links; never infer membership from a similar title.
  const saved = known.get(String(row.song_id))?.evidence ?? [];
  const ids = new Set([
    ...saved.map((entry) => new URL(entry.url).searchParams.get("id")),
    ...(detail.disc ?? []).map((disc) => String(disc.tax_id)),
  ]);
  const found: Evidence[] = [];
  for (const id of ids) {
    const response = await client.get("tax", id);
    if (response) found.push(...extractEvidence(response, row.song_id));
  }
  for (const live of detail.live ?? []) {
    if (found.some((entry) => entry.members?.length)) break;
    const response = await client.get("tax", live.tax_id);
    if (response) found.push(...extractEvidence(response, row.song_id));
  }
  return found;
}

export async function resolveCredits(
  client: FujiClient,
  row: DirectoryRow,
  response: Cached<MusicDetail>,
  overrides: Overrides,
  known: SupplementalEvidence,
  pages: PageStats,
): Promise<Selection> {
  const members = (response.data.member ?? []).filter((person) => person.name);
  if (members.length)
    return {
      members,
      units: [],
      credits: members,
      kind: "歌曲级关联成员（可能跨版本）",
      sourceUrls: [response.url],
    };
  // A reviewed association is authoritative even when its unit is empty. Falling
  // through would silently replace that decision with another recording's cast.
  const override = overrides.unitAssociations[String(row.song_id)];
  if (override) {
    const unit = await client.get("tax", override.unitId);
    return pickCredits(
      unit?.data.type === "unit" ? [rosterEvidence(unit.data, unit.url)] : [],
    );
  }
  const entries = await associatedRecordings(client, row, response.data, known);
  // Even a named unit with no member list counts as evidence. Scrape the page
  // only if the recordings supplied no evidence of any kind.
  if (!entries.length) {
    const html = await readUnitPage(client, row, pages);
    for (const id of html ? pageUnitIds(html) : []) {
      const unit = await client.get("tax", id);
      if (unit) entries.push(rosterEvidence(unit.data, unit.url));
    }
  }
  return pickCredits(entries);
}
