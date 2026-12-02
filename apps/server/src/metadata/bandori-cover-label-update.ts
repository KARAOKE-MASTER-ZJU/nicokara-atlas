import type { LibraryRow } from "../domains/library/model.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createPool, transaction } from "../db/database.js";
import { applyBandoriCoverLabels } from "../domains/metadata/bandori-covers.js";
import { validateLibrary } from "../domains/library/model.js";
import { saveHistorySnapshot } from "../domains/library/history.js";

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const report = await transaction(pool, async (client) => {
      const current = (
        await client.query<LibraryRow>(
          "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
        )
      ).rows[0];
      if (!current) throw Error("Missing main library");
      const data = structuredClone(current.data),
        reclassifiedTracks = applyBandoriCoverLabels(data);
      validateLibrary(data);
      if (args.includes("--dry-run") || !reclassifiedTracks)
        return { reclassifiedTracks, applied: false };
      const out = resolve(
        process.env.BANDORI_LABEL_BACKUP_OUT ?? "outputs/bandori-label-backups",
      );
      await mkdir(out, { recursive: true });
      const backup = join(out, `before-${randomUUID()}.json`);
      await writeFile(backup, JSON.stringify(current), {
        flag: "wx",
        mode: 0o600,
      });
      await saveHistorySnapshot(client, current.version, current.data, {
        background: true,
      });
      await client.query(
        "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
        [data, randomUUID()],
      );
      return {
        reclassifiedTracks,
        applied: true,
        backup,
        tracks: data.tracks.length,
        versions: data.versions.length,
        videos: data.videos.length,
      };
    });
    console.log(JSON.stringify(report));
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
