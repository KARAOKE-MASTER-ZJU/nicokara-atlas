import type { MigrationExport, MigratedAdmin } from "./migration-export.js";
import { resolveRuntimePaths } from "../runtime-paths.js";
import { readFile } from "node:fs/promises";
import { createPool, transaction } from "../infra/db/database.js";
import { validateLibrary } from "../modules/library/model.js";

export async function main(args: readonly string[]) {
  const input: MigrationExport = JSON.parse(await readFile(args[0], "utf8"));
  const admins: MigratedAdmin[] = JSON.parse(await readFile(args[1], "utf8"));
  if (
    input.format !== "nicokara-ecs-migration" ||
    input.library_state.length !== 1
  )
    throw new Error("Invalid migration export");
  const row = input.library_state[0],
    data = validateLibrary(row.data);
  if (admins.length !== input.admin_users.length)
    throw new Error("Administrator export is incomplete");
  for (const admin of admins)
    if (
      !input.admin_users.some((x) => x.user_id === admin.id) ||
      !/^\$2[aby]\$/.test(admin.password_hash)
    )
      throw new Error("Invalid administrator migration");
  const pool = createPool();
  try {
    await pool.query(await readFile(resolveRuntimePaths().schema, "utf8"));
    await transaction(pool, async (client) => {
      if (
        (await client.query("SELECT 1 FROM migration_runs LIMIT 1")).rows.length
      )
        throw new Error(
          "This database has already been migrated; refusing overwrite",
        );
      if (
        (await client.query("SELECT 1 FROM library_state LIMIT 1")).rows.length
      )
        throw new Error("Target database is not empty");
      await client.query(
        "INSERT INTO library_state(id,data,version) VALUES ('main',$1,$2)",
        [data, row.updated_at],
      );
      for (const profile of input.profiles)
        await client.query(
          "INSERT INTO profiles(id,username,created_at) VALUES ($1,$2,$3)",
          [profile.id, profile.username, profile.created_at],
        );
      for (const favorite of input.user_favorites)
        await client.query(
          "INSERT INTO user_favorites(profile_id,item_id,created_at) VALUES ($1,$2,$3)",
          [favorite.profile_id, favorite.item_id, favorite.created_at],
        );
      for (const admin of admins)
        await client.query(
          "INSERT INTO admins(id,email,password_hash) VALUES ($1,$2,$3)",
          [admin.id, admin.email, admin.password_hash],
        );
      const details = {
        tracks: data.tracks.length,
        videos: data.videos.length,
        profiles: input.profiles.length,
        favorites: input.user_favorites.length,
        admins: admins.length,
      };
      await client.query(
        "INSERT INTO migration_runs(id,source_version,details) VALUES ($1,$2,$3)",
        ["supabase-initial", row.updated_at, details],
      );
      console.log(
        JSON.stringify({ ...details, sourceVersion: row.updated_at }),
      );
    });
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
