import type {
  CatalogCursor,
  CatalogDelta,
  CatalogUploader,
} from "@atlas/shared/rules/catalog";
import type { CatalogSnapshot } from "./model.ts";
import { parseCatalog } from "./snapshot.ts";

export type PublicSnapshot = CatalogSnapshot & CatalogCursor;

export function hasCursor(
  snapshot: Partial<CatalogCursor>,
): snapshot is CatalogCursor {
  return (
    typeof snapshot.epoch === "string" &&
    snapshot.epoch.length > 0 &&
    typeof snapshot.version === "string" &&
    /^(0|[1-9]\d{0,18})$/.test(snapshot.version) &&
    (snapshot.uploadersUpdatedAt === null ||
      (typeof snapshot.uploadersUpdatedAt === "string" &&
        Number.isFinite(Date.parse(snapshot.uploadersUpdatedAt))))
  );
}

function mergeRows<T extends { id: string }>(
  base: readonly T[],
  changes: readonly T[],
  removed: readonly string[],
  positions?: readonly number[],
) {
  if (!changes.length && !removed.length) return base;
  const deleted = new Set(removed);
  const updates = new Map(changes.map((item) => [item.id, item]));
  const result: T[] = [];
  for (const item of base) {
    if (deleted.has(item.id)) continue;
    const update = updates.get(item.id);
    if (!update) result.push(item);
    else if (!positions) {
      result.push(update);
      updates.delete(item.id);
    }
  }
  if (!positions) return result.concat([...updates.values()]);
  if (positions.length !== changes.length)
    throw new Error("增量记录位置不完整");
  // 服务器按最终位置升序返回，先移除旧行，再按原始创建顺序插入。
  for (const [i, pos] of positions.entries()) {
    if (!Number.isInteger(pos) || pos < 0 || pos > result.length)
      throw new Error("增量记录位置越界");
    result.splice(pos, 0, changes[i]!);
  }
  return result;
}

function mergeUploaders(
  base: readonly CatalogUploader[],
  changed: readonly CatalogUploader[],
) {
  if (!changed.length) return base;
  const byId = new Map(base.map((u) => [u.mid, u]));
  for (const u of changed) byId.set(u.mid, u);
  return [...byId.values()].sort((a, b) => a.mid - b.mid);
}

/** 只合并公开的保存快照；未关联视频的展示卡片仍由 catalogForReading 生成。 */
export function mergeCatalogDelta(
  base: PublicSnapshot,
  delta: CatalogDelta,
): PublicSnapshot | null {
  if (
    delta.mode !== "delta" ||
    delta.epoch !== base.epoch ||
    !hasCursor(delta) ||
    BigInt(delta.version) < BigInt(base.version)
  )
    return null;
  if (
    delta.version === base.version &&
    delta.uploadersUpdatedAt === base.uploadersUpdatedAt
  )
    return base;
  const edits = parseCatalog({
    version: delta.version,
    songs: delta.upsertedSongs,
    videos: delta.upsertedVideos,
    categories: delta.categories ?? [],
    uploaders: delta.uploaders,
  });
  return {
    epoch: delta.epoch,
    version: delta.version,
    uploadersUpdatedAt: delta.uploadersUpdatedAt,
    songs: mergeRows(
      base.songs,
      edits.songs,
      delta.removedSongIds,
      delta.songPositions,
    ),
    videos: mergeRows(
      base.videos,
      edits.videos,
      delta.removedVideoIds,
      delta.videoPositions,
    ),
    categories: delta.categories === null ? base.categories : edits.categories,
    uploaders: mergeUploaders(base.uploaders, edits.uploaders),
  };
}
