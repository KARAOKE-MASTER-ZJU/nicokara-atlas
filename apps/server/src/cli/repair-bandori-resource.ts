import type { LibraryRow } from "../domains/library/model.js";
import type { Pool } from "pg";
import { writeFile, mkdir } from "node:fs/promises";
import { createPool, transaction } from "../db/database.js";
import { saveImportedLibrary } from "../domains/resources/import-service.js";
import { planSourceImport } from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
export async function repairBandoriResource(pool: Pool, apply = false) {
  return transaction(pool, async (client) => {
    const row = (
        await client.query<LibraryRow>(
          "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
        )
      ).rows[0],
      data = structuredClone(row.data),
      track = data.tracks.find(
        (t) =>
          t.id === "bandori:music:2cc716b01f6c2039412611f0fdc970c2" &&
          t.title === "前へススメ！",
      );
    if (!track) throw Error("Expected target song not found");
    const versions = data.versions.filter((v) => v.trackId === track.id),
      version =
        versions.find(
          (v) =>
            String(v.displayName).replace(/[’‘]/g, "'").toLowerCase() ===
            "poppin'party",
        ) || (versions.length === 1 ? versions[0] : null);
    if (!version) throw Error("Target singer is ambiguous");
    const unknownIds = new Set(
      data.versions
        .filter((v) =>
          data.tracks.some((t) => t.id === v.trackId && t.title === "未归类"),
        )
        .map((v) => v.id),
    );
    const resources = data.videos.filter(
      (v) =>
        unknownIds.has(v.songVersionId) &&
        /^BV1Yeam6TEFT#[12]$/.test(resourceIdentity(v.url)),
    );
    for (const video of resources) {
      const page = Number(new URL(video.url).searchParams.get("p") || 1);
      const source = {
        bvid: "BV1Yeam6TEFT",
        title: video.sourceTitle || video.title,
        sourceTags: video.sourceTags,
        parts: [{ page, part: video.sourcePartTitle || "" }],
      };
      const entry = planSourceImport(data.tracks, source, data.versions)[0];
      if (entry?.trackId !== track.id)
        throw Error("Match is not uniquely the expected song");
      if (
        data.videos.some(
          (v) =>
            v.id !== video.id &&
            versions.some((x) => x.id === v.songVersionId) &&
            resourceIdentity(v.url) === resourceIdentity(video.url),
        )
      )
        throw Error(
          "Target already has this page; manual duplicate reconciliation needed",
        );
    }
    const summary = { apply, moved: resources.length, target: track.title };
    if (!apply || !resources.length) return summary;
    await mkdir("/var/lib/nicokara-atlas/backups", { recursive: true });
    const backup =
      "/var/lib/nicokara-atlas/backups/bandori-resource-repair-" +
      Date.now() +
      ".json";
    await writeFile(
      backup,
      JSON.stringify({
        version: row.version,
        resources,
        trackId: track.id,
        versionId: version.id,
      }),
      { mode: 0o600, flag: "wx" },
    );
    resources.forEach((v) => (v.songVersionId = version.id));
    await saveImportedLibrary(
      client,
      row,
      data,
      {
        id: "system:bandori-resource-repair",
        username: "修复前へススメ资源归属",
        kind: "system",
      },
      "bandori-resource-repair",
    );
    return { ...summary, backup };
  });
}

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    console.log(
      JSON.stringify(
        await repairBandoriResource(pool, args.includes("--apply")),
      ),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
