import {
  replaceLockedLibrary,
  requireLockedLibrary,
} from "../modules/library/repository.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createPool, transaction } from "../infra/db/database.js";
import { applyFujiLibraryPolicy } from "../domains/metadata/fuji-library-policy.js";
import { validateLibrary } from "../modules/library/model.js";
export async function main(args: readonly string[]) {
  const pool = createPool();
  const apply = args.includes("--apply");
  const out = resolve(
    process.env.FUJI_POLICY_BACKUP_OUT ?? "outputs/fuji-policy-backups",
  );
  try {
    const result = await transaction(pool, async (client) => {
      const current = await requireLockedLibrary(client);
      const data = structuredClone(current.data);
      const retained = current.data.tracks.find(
        (track) => track.id === "fujiwarahaji:music:194",
      );
      if (!retained || retained.title !== "メッセージ")
        throw Error("Retained Message identity changed");
      const versionIds = new Set(
        current.data.versions
          .filter((version) => version.trackId === retained.id)
          .map((version) => version.id),
      );
      const retainedVideos = current.data.videos.filter((video) =>
        versionIds.has(video.songVersionId),
      );
      const report = applyFujiLibraryPolicy(data);
      validateLibrary(data);
      if (JSON.stringify(data.videos) !== JSON.stringify(current.data.videos))
        throw Error("Policy changed resources");
      if (!apply || !report.removedTracks.length)
        return {
          ...report,
          retainedResources: retainedVideos.length,
          applied: false,
        };
      await mkdir(out, { recursive: true });
      const backup = join(out, `before-${randomUUID()}.json`);
      await writeFile(backup, JSON.stringify(current), {
        flag: "wx",
        mode: 0o600,
      });
      await replaceLockedLibrary(client, current, data);
      return {
        ...report,
        retainedResources: retainedVideos.length,
        applied: true,
        backup,
      };
    });
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
