import { resolveRuntimePaths } from "../runtime-paths.js";
import type { CreditEntry } from "../domains/metadata/model.js";
import type { LibraryRow } from "../domains/library/model.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { createPool, transaction } from "../db/database.js";
import { validateLibrary } from "../domains/library/model.js";
import { saveHistorySnapshot } from "../domains/library/history.js";
import { applyBandoriOriginalCredits } from "../domains/metadata/bandori-original-credits.js";

export async function main(args: readonly string[]) {
  const manifest: { entries: CreditEntry[] } = JSON.parse(
    await readFile(resolveRuntimePaths().metadataCredits, "utf8"),
  );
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
            report = applyBandoriOriginalCredits(data, manifest);
          validateLibrary(data);
          if (
            JSON.stringify(data.tracks) !==
              JSON.stringify(current.data.tracks) ||
            JSON.stringify(data.videos) !== JSON.stringify(current.data.videos)
          )
            throw Error("Original credits changed songs or resources");
          const changed = JSON.stringify(data) !== JSON.stringify(current.data);
          if (changed && apply) {
            const out = resolve(
              process.env.BANDORI_CREDIT_BACKUP_OUT ||
                "outputs/bandori-original-credit-backups",
            );
            await mkdir(out, { recursive: true });
            await writeFile(
              join(out, `before-${randomUUID()}.json`),
              JSON.stringify(current),
              {
                flag: "wx",
                mode: 0o600,
              },
            );
            await saveHistorySnapshot(client, current.version, current.data, {
              background: true,
            });
            await client.query(
              "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
              [data, randomUUID()],
            );
          }
          return { ...report, changed, applied: changed && apply };
        }),
      ),
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
