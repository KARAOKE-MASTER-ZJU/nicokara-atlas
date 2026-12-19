import { openAtlasDatabase } from "./indexed-db.ts";
import { parseCatalog } from "@/domain/catalog/snapshot.ts";
import { hasCursor, type PublicSnapshot } from "@/domain/catalog/delta.ts";
import { isRecord } from "@/services/api/http.ts";

const schemaVersion = 1;
const store = "catalog";
const open = () =>
  openAtlasDatabase(indexedDB, "nicokara-public-catalog", schemaVersion, (db) =>
    db.createObjectStore(store),
  );

/** 只缓存公开曲库。解析失败时删掉坏记录，避免损坏的版本号挡住下次写入。 */
export async function readCachedCatalog(): Promise<PublicSnapshot | null> {
  try {
    const db = await open();
    try {
      return await new Promise<PublicSnapshot | null>((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        const entries = tx.objectStore(store);
        const read = entries.get("snapshot");
        let snapshot: PublicSnapshot | null = null;
        read.onsuccess = () => {
          const cached: unknown = read.result;
          if (cached === undefined) {
            entries.delete("cursor");
            return;
          }
          try {
            if (
              isRecord(cached) &&
              cached.schemaVersion === schemaVersion &&
              isRecord(cached.snapshot) &&
              Array.isArray(cached.snapshot.uploaders) &&
              Array.isArray(cached.snapshot.artists)
            ) {
              const data = parseCatalog(cached.snapshot);
              if (
                hasCursor(data) &&
                data.uploaders.length === cached.snapshot.uploaders.length &&
                data.songs.every(
                  (s) => s.status === "active" && Array.isArray(s.aliases),
                ) &&
                data.videos.every(
                  (v) => v.status === "reviewed" || v.status === "unreviewed",
                )
              )
                snapshot = data;
            }
          } catch {
            /* 损坏的缓存由网络全量替换 */
          }
          if (!snapshot) entries.clear();
        };
        tx.oncomplete = () => resolve(snapshot);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** 在同一读写事务中比较游标并写入，避免多个标签页互相覆盖新数据。 */
export async function cacheCatalog(
  snapshot: PublicSnapshot,
  previousEpoch?: string,
) {
  try {
    const db = await open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        const entries = tx.objectStore(store);
        const read = entries.get("cursor");
        const { epoch, version, uploadersUpdatedAt } = snapshot;
        read.onsuccess = () => {
          const value: unknown = read.result;
          const current = isRecord(value) && hasCursor(value) ? value : null;
          // 只拒绝更旧的写入，同一版本的全量响应仍可修复损坏的快照。
          if (current?.epoch === epoch) {
            if (
              BigInt(current.version) > BigInt(version) ||
              (current.version === version &&
                (current.uploadersUpdatedAt ?? "") > (uploadersUpdatedAt ?? ""))
            )
              return;
          } else if (current && current.epoch !== previousEpoch) return;
          entries.put({ epoch, version, uploadersUpdatedAt }, "cursor");
          entries.put({ schemaVersion, snapshot }, "snapshot");
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    /* 浏览器禁用存储或空间不足时仍可在内存中同步 */
  }
}
