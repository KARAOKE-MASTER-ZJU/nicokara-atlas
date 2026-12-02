import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import { openAtlasDatabase } from "./indexed-db.ts";

export interface HistorySummary {
  readonly id: number;
  readonly createdAt: string;
  readonly reason: string;
  readonly summary: {
    readonly tracks: number;
    readonly videos: number;
    readonly tags: number;
  };
  readonly bytes: number;
}

export interface HistoryRecord {
  readonly createdAt: string;
  readonly reason: string;
  readonly favoritesOwner?: string | null;
  readonly summary: HistorySummary["summary"];
  readonly data: CatalogSnapshot & { readonly favorites?: readonly string[] };
}

const maxSnapshots = 20,
  maxBytes = 128 * 1024 * 1024;
const versionStore = "versions",
  summaryStore = "summaries";

function metadata(record: HistoryRecord, id: IDBValidKey) {
  return {
    id,
    createdAt: record.createdAt,
    reason: record.reason,
    summary: record.summary,
    bytes: new Blob([JSON.stringify(record.data)]).size,
  };
}

function prune(transaction: IDBTransaction) {
  let position = 0,
    size = 0;
  const cursor = transaction.objectStore(summaryStore).openCursor(null, "prev");
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    position++;
    size += Number(row.value.bytes) || 0;
    if (position > 1 && (position > maxSnapshots || size > maxBytes)) {
      transaction.objectStore(versionStore).delete(row.key);
      row.delete();
    }
    row.continue();
  };
}

const open = () =>
  openAtlasDatabase(indexedDB, "nicokara-atlas-history", 2, (db, tx) => {
    if (!db.objectStoreNames.contains(versionStore))
      db.createObjectStore(versionStore, {
        keyPath: "id",
        autoIncrement: true,
      });
    if (db.objectStoreNames.contains(summaryStore)) return;
    const summaries = db.createObjectStore(summaryStore, { keyPath: "id" });
    const request = tx.objectStore(versionStore).openCursor();
    request.onsuccess = () => {
      const row = request.result;
      if (!row) return;
      summaries.put(metadata(row.value, row.key));
      row.continue();
    };
  });

async function transact<T>(
  names: string[],
  mode: IDBTransactionMode,
  operation: (tx: IDBTransaction) => IDBRequest<T>,
) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(names, mode);
      const request = operation(tx);
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () =>
        reject(tx.error ?? new Error("本机版本历史读写失败"));
    });
  } finally {
    db.close();
  }
}

export async function saveVersion(
  reason: string,
  document: CatalogSnapshot,
  favorites: readonly string[],
  owner: string | null,
) {
  const data = { ...document, favorites: [...favorites] };
  const record: HistoryRecord = {
    data,
    reason,
    favoritesOwner: owner,
    createdAt: new Date().toISOString(),
    summary: {
      tracks: data.tracks.length,
      videos: data.videos.length,
      tags: data.tags.length,
    },
  };
  return transact([versionStore, summaryStore], "readwrite", (tx) => {
    const request = tx.objectStore(versionStore).add(record);
    request.onsuccess = () => {
      tx.objectStore(summaryStore).put(metadata(record, request.result));
      prune(tx);
    };
    return request;
  });
}

export async function listVersions(): Promise<HistorySummary[]> {
  const items = await transact<HistorySummary[]>(
    [summaryStore],
    "readonly",
    (tx) => tx.objectStore(summaryStore).getAll(),
  );
  return items.sort((a, b) => b.id - a.id);
}

export const hasVersion = async () =>
  (await transact<number>([summaryStore], "readonly", (tx) =>
    tx.objectStore(summaryStore).count(),
  )) > 0;
export const readVersion = (id: number) =>
  transact<HistoryRecord | undefined>([versionStore], "readonly", (tx) =>
    tx.objectStore(versionStore).get(id),
  );
