import {
  replaceLockedLibrary,
  requireLockedLibrary,
} from "@/modules/library/repository.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createPool, transaction } from "@/infra/db/database.js";
import { applyBandoriCoverLabels } from "@/modules/metadata/sources/bandori/covers/library.js";
import { validateLibrary } from "@/modules/library/model.js";

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const report = await transaction(pool, async (client) => {
      const current = await requireLockedLibrary(client);

      const data = structuredClone(current.data);
      const reclassifiedTracks = applyBandoriCoverLabels(data);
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
      await replaceLockedLibrary(client, current, data);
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
