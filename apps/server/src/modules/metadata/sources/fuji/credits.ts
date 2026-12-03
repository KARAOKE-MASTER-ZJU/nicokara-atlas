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
// 按歌曲 ID 索引的历史补充证据映射（固定之前已探明的有效 disc/live URL）
export type SupplementalEvidence = Map<
  string,
  { songId: FujiId; evidence?: Evidence[] }
>;
// 组合名册回退来源标识（优先级低于单曲/现场实际曲目成员）
const unitRoster = "关联组合成员（非该曲实际阵容）";

function rosterEvidence(unit: Credit, url: string): Evidence {
  return { kind: unitRoster, members: unit.member ?? [], unit, url };
}

/**
 * 从唱片或演出详情中提取指定歌曲的演唱证据，将曲目级实际成员与关联组合名册分别记录
 * @param response tax 接口返回的唱片或演出快照
 * @param songId 目标歌曲 ID
 * @returns 提取出的演唱证据列表
 */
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
    // 仅当 setlist === true（有序曲目表）时，曲目行成员才对应单曲；否则整张碟/整场演出的总名单含其他曲目演员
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

/**
 * 按证据优先级汇总最终署名：曲目级直接演唱成员 > 关联组合名册成员 > 组合名义
 * @param entries 候选演唱证据列表
 * @returns 归一化后的成员、组合、最终署名列表、来源说明与依据 URL
 */
export function pickCredits(entries: Evidence[]): Selection {
  // 优先采用非组合名册的直接演唱证据；无直接成员时再回退到全部证据（含组合名册）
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

/**
 * 查询历史补充证据及歌曲自身关联的唱片与演出记录，提取演唱证据（绝不按相似歌名猜测关联）
 * @param client Fuji API 客户端
 * @param row 目录行
 * @param detail 歌曲详情
 * @param known 历史补充证据映射
 * @returns 收集到的演唱证据列表
 */
async function associatedRecordings(
  client: FujiClient,
  row: DirectoryRow,
  detail: MusicDetail,
  known: SupplementalEvidence,
) {
  // 先查历史补充证据和歌曲关联的 disc；未找到成员时再逐个查询关联 live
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

/**
 * 按 Fuji 署名解析优先级确定歌曲演唱者：1. 歌曲自身 member -> 2. 人工覆盖组合 -> 3. 关联唱片/演出证据 -> 4. 歌曲网页「ユニット」栏
 * @param client Fuji API 客户端
 * @param row 歌曲目录行
 * @param response 歌曲详情快照
 * @param overrides 人工排除与组合覆盖配置
 * @param known 历史补充证据映射
 * @param pages 网页抓取统计对象
 * @returns 解析出的最终署名与证据出处
 */
export async function resolveCredits(
  client: FujiClient,
  row: DirectoryRow,
  response: Cached<MusicDetail>,
  overrides: Overrides,
  known: SupplementalEvidence,
  pages: PageStats,
): Promise<Selection> {
  // 优先级 1：歌曲详情自带的 member 列表
  const members = (response.data.member ?? []).filter((person) => person.name);
  if (members.length)
    return {
      members,
      units: [],
      credits: members,
      kind: "歌曲级关联成员（可能跨版本）",
      sourceUrls: [response.url],
    };
  // 优先级 2：人工确认的组合覆盖（即使组合名册为空也以此为准，不回退到其他录音）
  const override = overrides.unitAssociations[String(row.song_id)];
  if (override) {
    const unit = await client.get("tax", override.unitId);
    return pickCredits(
      unit?.data.type === "unit" ? [rosterEvidence(unit.data, unit.url)] : [],
    );
  }
  // 优先级 3：歌曲关联的唱片与演出证据
  const entries = await associatedRecordings(client, row, response.data, known);
  // 优先级 4：完全无录音证据时才回退抓取歌曲网页的「ユニット」栏（仅有组合名也算已有证据）
  if (!entries.length) {
    const html = await readUnitPage(client, row, pages);
    for (const id of html ? pageUnitIds(html) : []) {
      const unit = await client.get("tax", id);
      if (unit) entries.push(rosterEvidence(unit.data, unit.url));
    }
  }
  return pickCredits(entries);
}
