import { create } from "@atlas/shared/rules/backup-data";
import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import { downloadText } from "../../services/browser/download.ts";
import { readPreference } from "../../services/storage/preferences.ts";
import { pageSizes } from "../catalog/use-catalog-browse.ts";

export function downloadLibraryBackup(
  document: CatalogSnapshot,
  favorites: readonly string[],
  owner: string,
) {
  const rawSize = Number(readPreference("nicokara-page-size"));
  const size = pageSizes.includes(rawSize) ? rawSize : 50;
  const backup = create(document, favorites, { pageSize: size }, owner);
  const filename =
    "nicokara-atlas-backup-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    ".json";
  downloadText(
    JSON.stringify(backup, null, 2),
    filename,
    "application/json;charset=utf-8",
  );
}
