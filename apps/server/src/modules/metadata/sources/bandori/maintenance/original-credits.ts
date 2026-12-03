import {
  replaceLockedLibrary,
  requireLockedLibrary,
} from "@/modules/library/repository.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import type { CreditEntry } from "@/modules/metadata/sources/bandori/covers/original-credits.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { createPool, transaction } from "@/infra/db/database.js";
import { validateLibrary } from "@/modules/library/model.js";
import { applyBandoriOriginalCredits } from "@/modules/metadata/sources/bandori/covers/original-credits.js";

export async function main(args: readonly string[]) {
  const manifest: { entries: CreditEntry[] } = JSON.parse(
    await readFile(resolveRuntimePaths().metadataCredits, "utf8"),
  );
  const pool = createPool();
  const apply = args.includes("--apply");
  try {
    console.log(
      JSON.stringify(
        await transaction(pool, async (client) => {
          const current = await requireLockedLibrary(client);

          const data = structuredClone(current.data);
          const report = applyBandoriOriginalCredits(data, manifest);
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
            await replaceLockedLibrary(client, current, data);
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
