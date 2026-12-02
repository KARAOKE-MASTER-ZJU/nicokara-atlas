import { validateLibrary } from "@atlas/shared/rules/backup-data";
import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import type { OwnedFavorites } from "../../domain/library/document.ts";
import {
  baselineForLocalSave,
  baselineVersion,
} from "../../domain/library/local-baseline.ts";
import { openAtlasDatabase } from "./indexed-db.ts";
import { readPreference } from "./preferences.ts";

const libraryKey = "nicokara-library";
const dirtyKey = "nicokara-library-dirty";
const baseKey = "nicokara-library-baseline";
const keys = [libraryKey, dirtyKey, baseKey] as const;
const localFavoritesKey = (owner: string) =>
  "nicokara-library-favorites:" + owner;

export interface CatalogCache {
  readonly stored: string | null;
  readonly dirty: boolean;
  readonly baseline: string | null;
  readonly version: string | null;
  readonly document: CatalogSnapshot | null;
}

type StoredTuple = readonly [string | null, string | null, string | null];

function stringValue(value: unknown) {
  return typeof value === "string" ? value : null;
}

const open = () =>
  openAtlasDatabase(indexedDB, "nicokara-atlas-library", 1, (db) => {
    if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
  });

function readWithMigration(db: IDBDatabase): Promise<StoredTuple> {
  const legacy = [
    readPreference(libraryKey),
    readPreference(dirtyKey),
    readPreference(baseKey),
  ] as const;
  const mayMigrate = legacy[0] !== null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("state", mayMigrate ? "readwrite" : "readonly");
    const store = tx.objectStore("state");
    const requests = keys.map((key) => store.get(key));
    let migrated = false;
    let values: StoredTuple = [null, null, null];
    let left = requests.length;
    for (const request of requests)
      request.onsuccess = () => {
        if (--left !== 0) return;
        const [snapshot, dirty, base] = requests.map((request) =>
          stringValue(request.result),
        );
        values = [snapshot ?? null, dirty ?? null, base ?? null];
        if (values[0] !== null || !mayMigrate) return;
        values = legacy;
        migrated = true;
        keys.forEach((key, i) => {
          const value = legacy[i];
          if (typeof value === "string") store.put(value, key);
          else store.delete(key);
        });
      };
    tx.oncomplete = () => {
      if (migrated) {
        try {
          keys.forEach((key, i) => {
            if (localStorage.getItem(key) === legacy[i])
              localStorage.removeItem(key);
          });
        } catch {
          /* The IndexedDB copy is committed even when legacy storage is unavailable. */
        }
      }
      resolve(values);
    };
    tx.onerror = tx.onabort = () =>
      reject(tx.error ?? new Error("无法读取本机曲库，旧缓存仍保留"));
  });
}

export async function loadCachedCatalog(): Promise<CatalogCache> {
  const db = await open();
  try {
    const [stored, dirty, baseline] = await readWithMigration(db);
    const document =
      stored === null ? null : validateLibrary(JSON.parse(stored));
    return {
      stored,
      dirty: dirty === "1",
      baseline,
      version: baselineVersion(baseline),
      document,
    };
  } finally {
    db.close();
  }
}

interface CacheWrite {
  readonly document: CatalogSnapshot;
  readonly expected: Pick<CatalogCache, "stored" | "baseline" | "dirty">;
  readonly dirty: boolean;
  readonly baseline: string | null;
  readonly favorites?: OwnedFavorites;
}

export async function writeCachedCatalog(
  input: CacheWrite,
): Promise<CatalogCache> {
  const document = validateLibrary(input.document);
  const stored = JSON.stringify(document);
  const { baseline, dirty } = input;
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite");
      const store = tx.objectStore("state");
      const requests = keys.map((key) => store.get(key));
      let left = requests.length;
      let issue: Error | undefined;
      for (const request of requests)
        request.onsuccess = () => {
          if (--left !== 0) return;
          const [storedBefore, dirtyBefore, baseBefore] = requests.map((item) =>
            stringValue(item.result),
          );
          if (
            storedBefore !== input.expected.stored ||
            (dirtyBefore === "1") !== input.expected.dirty ||
            baseBefore !== input.expected.baseline
          ) {
            issue = new Error("另一个页面已保存曲库，请先导出修改或重新载入");
            tx.abort();
            return;
          }
          store.put(stored, libraryKey);
          if (dirty) store.put("1", dirtyKey);
          else store.delete(dirtyKey);
          if (baseline === null) store.delete(baseKey);
          else store.put(baseline, baseKey);
          if (input.favorites)
            store.put(
              JSON.stringify(input.favorites.ids),
              localFavoritesKey(input.favorites.owner),
            );
        };
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () =>
        reject(issue ?? new Error("本机曲库保存失败，请检查设备存储空间"));
    });
    return {
      stored,
      dirty,
      baseline,
      version: baselineVersion(baseline),
      document,
    };
  } finally {
    db.close();
  }
}

export function saveCachedCatalog(input: {
  readonly document: CatalogSnapshot;
  readonly previous: CatalogSnapshot;
  readonly expected: CatalogCache;
  readonly favorites?: OwnedFavorites;
}) {
  const { expected } = input;
  return writeCachedCatalog({
    ...input,
    dirty: true,
    baseline: baselineForLocalSave(
      expected.baseline,
      expected.dirty,
      expected.version,
      input.previous,
    ),
  });
}

export async function readRestoredFavorites(
  owner: string,
): Promise<readonly string[] | null> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("state", "readonly");
      const request = tx.objectStore("state").get(localFavoritesKey(owner));
      tx.oncomplete = () => {
        try {
          const value: unknown = JSON.parse(
            stringValue(request.result) ?? "null",
          );
          resolve(
            Array.isArray(value) &&
              value.every((item) => typeof item === "string")
              ? value
              : null,
          );
        } catch {
          resolve(null);
        }
      };
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function writeRestoredFavorites(
  owner: string,
  ids: readonly string[],
) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite");
      tx.objectStore("state").put(
        JSON.stringify(ids),
        localFavoritesKey(owner),
      );
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
