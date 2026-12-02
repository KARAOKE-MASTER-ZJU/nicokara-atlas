import type { MetadataCatalog } from "../domains/metadata/catalog.js";
import type { BandoriCollectionReport } from "./bandori-full.js";
import type { LibraryRow } from "../domains/library/model.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { createPool, transaction } from "../db/database.js";
import { validateLibrary } from "../domains/library/model.js";
import { saveHistorySnapshot } from "../domains/library/history.js";
import { applyBandoriCoverPerformers } from "../domains/metadata/bandori-cover-performers.js";

export async function main(args: readonly string[]) {
  const root = process.env.BANDORI_OUTPUT_ROOT || "outputs";
  const full: MetadataCatalog = JSON.parse(
    await readFile(join(root, "bang-dream-jp/catalog.json"), "utf8"),
  );
  const collection: BandoriCollectionReport = JSON.parse(
    await readFile(join(root, "bang-dream-jp/report.json"), "utf8"),
  );
  if (
    collection.region !== "jp" ||
    collection.failures.length ||
    !collection.sourceCounts.bestdori ||
    !collection.sourceCounts.moenotes
  )
    throw Error("Both JP sources must be successfully collected");
  const pool = createPool(),
    apply = args.includes("--apply");
  try {
    console.log(
      JSON.stringify(
        await transaction(pool, async (client) => {
          const current = (
            await client.query<LibraryRow>(
              "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
            )
          ).rows[0];
          if (!current) throw Error("Missing main library");
          const data = structuredClone(current.data),
            report = applyBandoriCoverPerformers(data, full);
          validateLibrary(data);
          if (
            JSON.stringify(data.tracks) !==
              JSON.stringify(current.data.tracks) ||
            data.videos.length !== current.data.videos.length
          )
            throw Error(
              "Cover performer update changed songs or removed resources",
            );
          const oldVideos = new Map(current.data.videos.map((v) => [v.id, v]));
          for (const video of data.videos) {
            const old = oldVideos.get(video.id);
            if (
              !old ||
              JSON.stringify({ ...old, songVersionId: video.songVersionId }) !==
                JSON.stringify(video)
            )
              throw Error("Cover performer update changed resource contents");
          }
          const changed = JSON.stringify(data) !== JSON.stringify(current.data);
          let backup;
          if (changed && apply) {
            const out = resolve(
              process.env.BANDORI_COVER_BACKUP_OUT ||
                "outputs/bandori-cover-performer-backups",
            );
            await mkdir(out, { recursive: true });
            backup = join(out, `before-${randomUUID()}.json`);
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
          }
          return { ...report, changed, applied: changed && apply, backup };
        }),
      ),
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
