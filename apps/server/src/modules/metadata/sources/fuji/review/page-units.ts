import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { pageUnitIds } from "@/modules/metadata/sources/fuji/unit-page.js";
import type {
  Cached,
  FujiId,
  MusicDetail,
  Overrides,
} from "@/modules/metadata/sources/fuji/types.js";
import { FujiClient } from "@/modules/metadata/sources/fuji/client.js";

async function reviewPage(
  out: string,
  id: FujiId,
  detail: MusicDetail,
  stats: { pageHits: number; pageCalls: number },
): Promise<{ html: string } | { error: string; stop: boolean }> {
  const path = join(out, "raw", `page-music-${id}.html`);
  let html;
  try {
    html = await fs.readFile(path, "utf8");
    stats.pageHits++;
  } catch {
    await new Promise((r) => setTimeout(r, 1000));
    const r = await fetch(detail.link, {
      headers: { "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)" },
      signal: AbortSignal.timeout(30000),
    });
    stats.pageCalls++;
    html = await r.text();
    if (
      r.status === 403 ||
      /captcha|cf-chl-|verify you are human/i.test(html)
    ) {
      await fs.writeFile(join(out, "raw", `page-${id}-challenge.html`), html);
      return { error: "challenge/403", stop: true };
    }
    if (!r.ok) {
      return { error: "HTTP " + r.status, stop: false };
    }
    await fs.writeFile(path, html);
  }
  return { html };
}

export async function main(_args: readonly string[]) {
  const out = resolve("outputs/idolmaster-originals");
  const read = async <T>(p: string): Promise<T> =>
    JSON.parse(await fs.readFile(join(out, p), "utf8"));
  const report = await read<{ pendingItems: { songId: FujiId }[] }>(
    "song-members-report.json",
  );
  const overrides = await read<Overrides>("song-overrides.json");
  const client = new FujiClient(out, {
    acceptTaxonomy: (row, id) =>
      row.type === "unit" && String(row.tax_id) === String(id),
  });
  const stats = { pageCalls: 0, pageHits: 0 };
  const failures = [];
  for (const song of report.pendingItems) {
    const detail = (
      await read<Cached<MusicDetail>>(`raw/music-${song.songId}.json`)
    ).data;
    const page = await reviewPage(out, song.songId, detail, stats);
    if ("error" in page) {
      failures.push({ id: song.songId, error: page.error });
      if (page.stop) break;
      continue;
    }
    const links = pageUnitIds(page.html);
    if (!links.length) {
      failures.push({
        id: song.songId,
        error: "No explicit unit link in song table",
      });
      continue;
    }
    const id = Number(links[0]);
    try {
      await client.get("tax", id);
      overrides.unitAssociations[String(song.songId)] = {
        unitId: id,
        basis: "来源歌曲页面ユニット链接",
        sourceUrl: detail.link,
      };
    } catch (e) {
      failures.push({
        id: song.songId,
        unitId: id,
        error: (e as Error).message,
      });
      if (client.blocked) break;
    }
  }
  const { pageCalls, pageHits } = stats;
  await fs.writeFile(
    join(out, "song-overrides.json"),
    JSON.stringify(overrides, null, 2),
  );
  await fs.writeFile(
    join(out, "page-unit-report.json"),
    JSON.stringify(
      { pageCalls, pageHits, client: client.stats, failures },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      {
        pageCalls,
        pageHits,
        client: client.stats,
        failures,
        associations: overrides.unitAssociations,
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
