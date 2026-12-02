import type { LibraryVideo } from "../modules/library/model.js";
import fs from "node:fs";
import assert from "node:assert/strict";
import { createPool } from "../infra/db/database.js";
import { readLibrary } from "../modules/library/read.js";
import { saveLibrary } from "../modules/library/write.js";
import { resetVocalTags } from "../domains/vocal/maintenance-reset-vocal-tags.js";

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const current = (await readLibrary(pool))!;
    const backup = args[0];
    fs.writeFileSync(backup, JSON.stringify(current), {
      flag: "wx",
      mode: 0o600,
    });
    const data = resetVocalTags(current.data);
    assert.equal(data.videos.length, current.data.videos.length);
    const strip = (v: LibraryVideo) => ({
      ...v,
      tagIds: v.tagIds.filter(
        (id) =>
          ![
            "on",
            "off",
            "vocal-unmarked",
            "custom-vocal-conflict-temp",
          ].includes(id),
      ),
    });
    assert.deepEqual(data.videos.map(strip), current.data.videos.map(strip));
    assert.deepEqual(resetVocalTags(data), data);
    for (const v of data.videos)
      assert.equal(
        v.tagIds.filter((id) => ["on", "off", "vocal-unmarked"].includes(id))
          .length,
        1,
      );
    const saved = await saveLibrary(pool, data, current.version);
    const verified = (await readLibrary(pool))!;
    assert.equal(verified.version, saved.version);
    assert.deepEqual(verified.data.videos, saved.data.videos);
    const counts = Object.fromEntries(
      ["on", "off", "vocal-unmarked"].map((id) => [
        id,
        verified.data.videos.filter((v) => v.tagIds.includes(id)).length,
      ]),
    );
    console.log(
      JSON.stringify({
        backup,
        total: data.videos.length,
        changed: data.videos.filter(
          (v, i) =>
            JSON.stringify(v.tagIds) !==
            JSON.stringify(current.data.videos[i].tagIds),
        ).length,
        counts,
        version: saved.version,
      }),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
