import type {
  Cached,
  FujiEndpoint,
  FujiId,
  MusicDetail,
  Overrides,
  Taxonomy,
} from "./fuji-source.js";
import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { FujiClient } from "./fuji-client.js";
export async function main(_args: readonly string[]) {
  const out = resolve("outputs/idolmaster-originals");
  const read = async <T>(p: string): Promise<T> =>
    JSON.parse(await fs.readFile(join(out, p), "utf8"));
  const report = await read<{ pendingItems: { songId: FujiId }[] }>(
    "song-members-report.json",
  );
  const overrides = await read<Overrides>("song-overrides.json");
  class Units extends FujiClient {
    valid(raw: unknown, k: FujiEndpoint, id: FujiId | null) {
      const d = raw as Taxonomy | null;
      return (
        k === "tax" && d?.type === "unit" && String(d.tax_id) === String(id)
      );
    }
  }
  const client = new Units(out);
  let pageCalls = 0,
    pageHits = 0;
  const failures = [];
  for (const song of report.pendingItems) {
    const detail = (
      await read<Cached<MusicDetail>>(`raw/music-${song.songId}.json`)
    ).data;
    const path = join(out, "raw", `page-music-${song.songId}.html`);
    let html;
    try {
      html = await fs.readFile(path, "utf8");
      pageHits++;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
      const r = await fetch(detail.link, {
        headers: { "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)" },
        signal: AbortSignal.timeout(30000),
      });
      pageCalls++;
      html = await r.text();
      if (
        r.status === 403 ||
        /captcha|cf-chl-|verify you are human/i.test(html)
      ) {
        await fs.writeFile(
          join(out, "raw", `page-${song.songId}-challenge.html`),
          html,
        );
        failures.push({ id: song.songId, error: "challenge/403" });
        break;
      }
      if (!r.ok) {
        failures.push({ id: song.songId, error: `HTTP ${r.status}` });
        continue;
      }
      await fs.writeFile(path, html);
    }
    // Only the explicit song information table's unit row, never similar-song links.
    const row = html.match(
      /<tr[^>]*>\s*<t[hd][^>]*>\s*ユニット\s*<\/t[hd]>[\s\S]*?<\/tr>/,
    )?.[0];
    const links = [
      ...(row ?? "").matchAll(
        /href=["']https:\/\/fujiwarahaji\.me\/unit\/(\d+)\/?["'][^>]*>([\s\S]*?)<\/a>/g,
      ),
    ];
    if (!links.length) {
      failures.push({
        id: song.songId,
        error: "No explicit unit link in song table",
      });
      continue;
    }
    const id = Number(links[0][1]);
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
