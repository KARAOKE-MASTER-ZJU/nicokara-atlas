import { checkDatabase } from "../../infra/db/database.js";
import type { DatabaseQuery } from "../../infra/db/database.js";

export async function readHealth(db: DatabaseQuery, readOnly: boolean) {
  await checkDatabase(db);
  return {
    service: "nicokara-atlas",
    success: true,
    storage: "ecs-postgresql",
    readOnly,
  };
}
