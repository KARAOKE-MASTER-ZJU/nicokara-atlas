import type { MigrationExport } from "./migration-export.js";
import { readFile } from "node:fs/promises";
import { createPool, transaction } from "../infra/db/database.js";
import { validateLibrary } from "../modules/library/model.js";

export async function main(args: readonly string[]) {
  const input: MigrationExport = JSON.parse(await readFile(args[0], "utf8"));
  if (
    input.format !== "nicokara-ecs-migration" ||
    input.library_state.length !== 1
  )
    throw new Error("Invalid migration export");
  const row = input.library_state[0],
    data = validateLibrary(row.data),
    pool = createPool();
  try {
    await transaction(pool, async (client) => {
      const migration = (
        await client.query(
          "SELECT source_version FROM migration_runs WHERE id='supabase-initial'",
        )
      ).rows[0];
      if (!migration) throw new Error("Initial migration is missing");
      const current = (
        await client.query(
          "SELECT version FROM library_state WHERE id='main' FOR UPDATE",
        )
      ).rows[0];
      if (current.version !== migration.source_version)
        throw new Error(
          "ECS has received edits; refusing final-import overwrite",
        );
      if (
        (
          await client.query(
            "SELECT 1 FROM migration_runs WHERE id='supabase-final'",
          )
        ).rows.length
      )
        throw new Error("Final migration already completed");
      if (
        (await client.query("SELECT count(*)::int AS n FROM admins")).rows[0]
          .n !== input.admin_users.length
      )
        throw new Error("Administrator list changed during migration");
      await client.query(
        "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
        [data, row.updated_at],
      );
      // Before cutover no application traffic uses ECS. Replace only source-managed account and favorite rows.
      await client.query("DELETE FROM user_favorites");
      await client.query("DELETE FROM profiles");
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
      const details = {
        tracks: data.tracks.length,
        videos: data.videos.length,
        profiles: input.profiles.length,
        favorites: input.user_favorites.length,
        admins: input.admin_users.length,
      };
      await client.query(
        "INSERT INTO migration_runs(id,source_version,details) VALUES ($1,$2,$3)",
        ["supabase-final", row.updated_at, details],
      );
      console.log(
        JSON.stringify({
          ...details,
          sourceVersion: row.updated_at,
          final: true,
        }),
      );
    });
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
