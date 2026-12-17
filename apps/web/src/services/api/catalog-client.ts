import type {
  CatalogChange,
  CatalogCursor,
  CatalogDelta,
  CatalogChangeResult,
} from "@atlas/shared/rules/catalog";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { parseCatalog } from "@/domain/catalog/snapshot.ts";
import { apiRequest, ApiError } from "./http.ts";

/**
 * 读取整个曲库
 * @param all 是否包含已排除的记录（需要登录）
 */
export async function readCatalog(all = false): Promise<CatalogSnapshot> {
  return parseCatalog(
    await apiRequest("/library" + (all ? "?all=1" : ""), {
      cache: all ? "no-store" : "no-cache",
    }),
  );
}

export async function readCatalogDelta(
  cursor: CatalogCursor,
): Promise<CatalogDelta | null> {
  const params = new URLSearchParams({
    since: cursor.version,
    epoch: cursor.epoch,
  });
  if (cursor.uploadersUpdatedAt)
    params.set("uploadersSince", cursor.uploadersUpdatedAt);
  try {
    return (await apiRequest("/library/delta?" + params, {
      cache: "no-store",
    })) as CatalogDelta;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** 在一个事务中保存一批修改；任何一条失败则整批不生效 */
export async function saveChanges(changes: readonly CatalogChange[]) {
  return (await apiRequest("/changes", {
    body: { changes },
  })) as CatalogChangeResult;
}

export interface HistoryEntry {
  readonly id: string;
  readonly at: string;
  readonly actor: string;
  readonly action: "create" | "update" | "delete" | "revert";
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
  readonly reverts: string | null;
}

/** 一条记录的操作历史，最新的在前 */
export async function readHistory(
  entity: "song" | "video" | "category",
  id: string,
) {
  return (await apiRequest(
    "/audit?" + new URLSearchParams({ entity, id }),
  )) as HistoryEntry[];
}
