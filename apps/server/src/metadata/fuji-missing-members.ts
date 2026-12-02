import type {
  Cached,
  Credit,
  DirectoryRow,
  FujiEndpoint,
  FujiId,
  MusicDetail,
  Taxonomy,
} from "./fuji-source.js";
interface UnitRow {
  id: string;
  name: string;
  member: Credit[];
  url: string;
  track: number;
  container: string;
  type: string;
}
interface Membership {
  kind: string;
  members: Credit[];
  url: string;
  container: string;
  localKey?: string;
  unitName?: string;
  unitId?: string;
}
interface Target {
  songId: FujiId;
  name: string;
  evidence: Membership[];
  units: UnitRow[];
  liveIds: string[];
}
import fs from "node:fs/promises";
import { resolve, join } from "node:path";
import { FujiClient } from "./fuji-client.js";
import { atomicJson } from "../modules/metadata/collection/snapshot-files.js";
export async function main(args: readonly string[]) {
  const out = resolve("outputs/idolmaster-originals");
  const read = async <T>(p: string): Promise<T> =>
    JSON.parse(await fs.readFile(p, "utf8"));
  const directory = (
    await read<Cached<DirectoryRow[]>>(join(out, "raw/list-music.json"))
  ).data;
  const missing = [];
  for (const s of directory.filter(
    (s) => !["cover", "remix"].includes(s.music_type),
  )) {
    const r = await read<Cached<MusicDetail>>(
      join(out, `raw/music-${s.song_id}.json`),
    ).catch(() => null);
    if (r && !r.data.member?.length) missing.push(r);
  }
  const targets = new Map<string, Target>(
    missing.map((r) => [
      String(r.data.song_id),
      {
        songId: r.data.song_id,
        name: r.data.name,
        evidence: [],
        units: [],
        liveIds: (r.data.live ?? []).map((l) => String(l.tax_id)),
      },
    ]),
  );
  class SupplementalClient extends FujiClient {
    valid(raw: unknown, k: FujiEndpoint, id: FujiId | null) {
      const d = raw as Taxonomy | null;
      if (k === "tax")
        return (
          ["disc", "live", "unit"].includes(d?.type ?? "") &&
          String(d!.tax_id) === String(id) &&
          (d!.type === "unit"
            ? Array.isArray(d!.member)
            : Array.isArray(d!.music ?? d!.song))
        );
      return super.valid(d, k, id);
    }
  }
  const client = new SupplementalClient(out, {
    delay: Number(process.env.FUJI_DELAY_MS ?? 1000),
    offline: args.includes("--offline"),
  });
  const cache = new Map<string, Cached<Taxonomy>>();
  let scanned = 0;
  for (const folder of [
    join(out, "raw"),
    resolve("outputs/song-metadata/cache"),
    resolve("outputs/idolmaster-full"),
  ]) {
    for (const f of await fs.readdir(folder).catch(() => [])) {
      if (!f.endsWith(".json")) continue;
      const r = await read<Cached<Taxonomy>>(join(folder, f)).catch(() => null),
        d = r?.data;
      if (
        !r?.url?.startsWith("https://api.fujiwarahaji.me/v4/tax?") ||
        !["disc", "live", "unit"].includes(d?.type ?? "") ||
        Date.now() - r.time > client.ttl
      )
        continue;
      cache.set(String(d!.tax_id), r);
      scanned++;
    }
  }
  function collect(r: Cached<Taxonomy>) {
    const d = r.data;
    if (!["disc", "live"].includes(d.type)) return;
    for (const [i, t] of (d.music ?? d.song ?? []).entries()) {
      const target = targets.get(String(t.song_id));
      if (!target) continue;
      for (const u of t.unit ?? [])
        target.units.push({
          id: String(u.tax_id),
          name: u.name,
          member: u.member ?? [],
          url: r.url,
          track: i,
          container: d.name,
          type: d.type,
        });
      // Whole-event casts and unordered disc associations never establish track performers.
      if (d.setlist === true && t.member?.length)
        target.evidence.push({
          kind: d.type === "live" ? "现场演唱成员" : "唱片曲目成员",
          members: t.member,
          url: r.url,
          container: d.name,
          localKey: `local:${d.type}:${d.tax_id}:row:${i}`,
        });
    }
  }
  for (const r of cache.values()) collect(r);
  let cacheHits = 0;
  const failures = [];
  const liveIds = [...new Set([...targets.values()].flatMap((t) => t.liveIds))];
  // Query only events associated with unresolved songs. One event response may resolve several songs.
  for (const id of liveIds) {
    if (
      ![...targets.values()].some(
        (t) => t.liveIds.includes(id) && !t.evidence.length,
      )
    )
      continue;
    if (cache.has(id)) {
      cacheHits++;
      continue;
    }
    try {
      const r = await client.get("tax", id);
      if (r) {
        cache.set(id, r);
        collect(r);
      }
    } catch (e) {
      failures.push({ id, error: (e as Error).message });
      if (client.blocked) break;
    }
  }
  for (const t of targets.values())
    for (const u of t.units) {
      let members = u.member;
      if (!members.length) {
        let r: Cached<Taxonomy> | null | undefined = cache.get(u.id);
        if (r) cacheHits++;
        else if (!client.blocked)
          try {
            r = await client.get("tax", u.id);
            if (r) cache.set(u.id, r);
          } catch (e) {
            failures.push({ id: u.id, error: (e as Error).message });
          }
        if (r?.data.type === "unit") members = r.data.member ?? [];
      }
      if (members.length)
        t.evidence.push({
          kind: "关联组合成员（非该曲实际阵容）",
          members,
          url: u.url,
          container: u.container,
          unitName: u.name,
          unitId: u.id,
        });
    }
  const songs = [...targets.values()].map((t) => {
    const direct = t.evidence.filter(
      (e) =>
        e.kind !== "关联组合成员（非该曲实际阵容）" &&
        e.members.some((p) => p.type === "idol"),
    );
    const selected = direct.length ? direct : t.evidence;
    const unique = new Map<string, Credit>();
    for (const e of selected)
      for (const p of e.members)
        if (p.name && p.type === "idol")
          unique.set(String(p.tax_id ?? p.name), p);
    return {
      ...t,
      members: [...unique.values()],
      unstructuredCredits: [
        ...new Set(
          t.evidence.flatMap((e) =>
            e.members.filter((p) => p.type !== "idol").map((p) => p.name),
          ),
        ),
      ],
      memberSource: [...new Set(selected.map((e) => e.kind))].join("；"),
      sourceUrls: [...new Set(selected.map((e) => e.url))],
    };
  });
  await atomicJson(join(out, "supplemental-members.json"), {
    report: {
      missingSongs: targets.size,
      recovered: songs.filter((s) => s.members.length).length,
      stillMissing: songs.filter((s) => !s.members.length).length,
      scannedCacheResponses: scanned,
      localTaxCacheHits: cacheHits,
      client: client.stats,
      failures,
    },
    songs,
  });
  console.log(
    JSON.stringify(
      {
        report: {
          recovered: songs.filter((s) => s.members.length).length,
          stillMissing: songs.filter((s) => !s.members.length).length,
          client: client.stats,
          failures,
        },
        songs: songs.map((s) => ({
          id: s.songId,
          name: s.name,
          members: s.members.map((p) => p.name),
          source: s.memberSource,
          units: s.units.map((u) => u.name),
        })),
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
