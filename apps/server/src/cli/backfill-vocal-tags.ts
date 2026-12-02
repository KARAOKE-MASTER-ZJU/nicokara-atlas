import fs from "node:fs";
import { createPool } from "../infra/db/database.js";
import { saveLibrary } from "../modules/library/write.js";
import { readLibrary } from "../modules/library/read.js";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";

export async function main(args: readonly string[]) {
  const plan: { rows: { id: string }[] } = JSON.parse(
    fs.readFileSync(args[0], "utf8"),
  );
  const ids = new Set(plan.rows.map((r) => r.id));
  const pool = createPool();
  try {
    const current = (await readLibrary(pool))!,
      data = structuredClone(current.data);
    const changes = [];
    for (const v of data.videos) {
      if (!ids.has(v.id) || v.tagIds.some((t) => t === "on" || t === "off"))
        continue;
      const split = v.title.lastIndexOf(" / ");
      const inferred = inferVideoTags(
        v.sourceTitle ?? (split < 0 ? v.title : v.title.slice(0, split)),
        v.sourcePartTitle ?? (split < 0 ? "" : v.title.slice(split + 3)),
        v.url,
      );
      if (inferred.length === 1) {
        v.tagIds.push(inferred[0]);
        changes.push({ id: v.id, url: v.url, tag: inferred[0] });
      }
    }
    for (const id of ["on", "off"])
      if (!data.tags.some((t) => t.id === id))
        data.tags.push({
          id,
          name: id === "on" ? "On Vocal" : "Off Vocal",
          scope: "video",
        });
    if (args.includes("--apply") && changes.length)
      await saveLibrary(pool, data, current.version);
    console.log(
      JSON.stringify({
        applied: args.includes("--apply"),
        changed: changes.length,
        changes,
      }),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
