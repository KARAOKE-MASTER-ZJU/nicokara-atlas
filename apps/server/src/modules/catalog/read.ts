import type { Pool, PoolClient } from "pg";
import type { CatalogDocument } from "@atlas/shared/rules/catalog";
import { transaction } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { fail, checkId, requireEditor } from "./model.js";
import type { Entity } from "./model.js";
import * as repository from "./repository.js";

/**
 * 读取整个曲库；各表在同一个只读快照中读取，修订号与内容一致
 * @param pool 数据库连接池
 * @param includeRejected 是否包含已排除的记录（管理视图）
 */
export function readCatalog(
  pool: Pick<Pool, "connect">,
  includeRejected = false,
): Promise<CatalogDocument> {
  return readSnapshot(pool, (client) =>
    repository.readAll(client, includeRejected),
  );
}

export function readSnapshot<T>(
  pool: Pick<Pool, "connect">,
  read: (client: PoolClient) => Promise<T>,
) {
  return transaction(pool, async (client) => {
    await client.query(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    return read(client);
  });
}

type PublicSnapshot = { etag: string; json: string };
function catalogTag(meta: Awaited<ReturnType<typeof repository.catalogMeta>>) {
  return `W/"${meta.epoch}-${meta.version}-${meta.uploadersUpdatedAt ?? "0"}"`;
}

function matches(header: string | undefined, tag: string) {
  return header?.split(",").some((part) => {
    const value = part.trim();
    return value === "*" || value.replace(/^W\//, "") === tag.slice(2);
  });
}

// 每个站点只保留一份公开快照。先查版本，只有相同版本的请求才共用正在进行的读取。
export function publicCatalogReader(pool: Pool) {
  let cached: PublicSnapshot | undefined;
  let inFlight: { etag: string; result: Promise<PublicSnapshot> } | undefined;

  async function build() {
    const snapshot = await readSnapshot(pool, async (client) => {
      // 初次查版本后可能已有写入，响应的标识必须和正文来自同一份快照。
      const meta = await repository.catalogMeta(client);
      const data = await repository.readAll(client, false, meta.version);
      return { etag: catalogTag(meta), data: { ...data, ...meta } };
    });
    return { etag: snapshot.etag, json: JSON.stringify(snapshot.data) };
  }

  return async (
    ifNoneMatch?: string,
  ): Promise<{ etag: string; json?: string }> => {
    const etag = catalogTag(await repository.catalogMeta(pool));
    if (matches(ifNoneMatch, etag)) return { etag };
    if (cached?.etag === etag) return cached;
    if (inFlight?.etag === etag) return inFlight.result;
    const result = build();
    inFlight = { etag, result };
    try {
      const snapshot = await result;
      if (inFlight?.result === result) cached = snapshot;
      return snapshot;
    } finally {
      if (inFlight?.result === result) inFlight = undefined;
    }
  };
}

const entities = new Set<Entity>(["song", "video", "category", "artist"]);

/** 未处理的报错（编辑者查看） */
export async function readOpenReports(pool: Pool, actor: Actor) {
  requireEditor(actor);
  return repository.openReports(pool);
}

/**
 * 查询一条记录的操作历史
 * @param pool 数据库连接池
 * @param entity song、video、category 或 artist
 * @param id 记录 id
 * @param actor 当前登录账号
 */
export async function readHistory(
  pool: Pool,
  entity: unknown,
  id: unknown,
  actor: Actor,
) {
  requireEditor(actor);
  if (!entities.has(entity as Entity)) throw fail(400, "记录类型不正确");
  // 分类的历史里还有它下级的调顺序记录；顶层的调顺序记在空 id 下
  const key = entity === "category" && id === "" ? "" : checkId(id);
  const rows = await repository.listAudit(pool, entity as Entity, key);
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    action: row.action,
    before: row.before,
    after: row.after,
    reverts: row.reverts,
  }));
}
