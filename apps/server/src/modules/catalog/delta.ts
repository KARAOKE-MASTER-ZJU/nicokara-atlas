import type { Pool, PoolClient } from "pg";
import type { CatalogDelta } from "@atlas/shared/rules/catalog";
import { readSnapshot } from "./read.js";
import {
  artistColumns,
  catalogMeta,
  categoryColumns,
  songColumns,
  publicVideoColumns,
  uploaderColumns,
  toArtist,
  toCategory,
  toSong,
  toUploader,
  toVideo,
  type AuditRow,
} from "./repository.js";

/**
 * 增量最多跨越的操作日志条数，落后更多时要求整份重读。增量每条资源约 0.6 KB；
 * 全量 16 MB，曲库一改缓存就作废、重新生成要 7 秒多，所以默认放宽到 1 万条（2026-12-20 试验站实测）。
 * 配置写错时在启动阶段报错。
 */
export function configuredDeltaMaxChanges() {
  const value = process.env.CATALOG_DELTA_MAX_CHANGES ?? "10000";
  const limit = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(limit))
    throw new Error("CATALOG_DELTA_MAX_CHANGES 必须是正整数");
  return limit;
}

type Change = Pick<AuditRow, "id" | "entity" | "entity_id" | "action"> & {
  previous: string | null;
};
const publicStates = new Set(["active", "reviewed", "unreviewed"]);

// 只为新出现、恢复或重建的记录计算位置。隐藏、删除和普通修改不改变其余记录的顺序。
async function changedRows(
  client: PoolClient,
  changes: Change[],
  entity: "song" | "video",
) {
  const relevant = changes.filter((c) => c.entity === entity);
  const ids = [...new Set(relevant.map((c) => c.entity_id))];
  if (!ids.length) return { rows: [], removed: [], positions: undefined };
  const song = entity === "song";
  const table = song ? "songs" : "videos";
  const visible = song
    ? "status<>'excluded'"
    : "status NOT IN ('rejected','pending')";
  const columns = song ? songColumns : publicVideoColumns;
  const { rows } = await client.query(
    `SELECT ${columns} FROM ${table} WHERE id=ANY($1::text[]) AND ${visible} ORDER BY created_at,id`,
    [ids],
  );
  const present = new Set(rows.map((row) => row.id as string));
  const formerlyPublic = new Set(
    relevant
      .filter((c) => publicStates.has(c.previous ?? ""))
      .map((c) => c.entity_id),
  );
  // 一直不公开的条目连编号也不返回。
  const removed = ids.filter(
    (id) => !present.has(id) && formerlyPublic.has(id),
  );
  let positions: number[] | undefined;
  if (
    relevant.some(
      (c) => present.has(c.entity_id) && !publicStates.has(c.previous ?? ""),
    )
  ) {
    const order = await client.query<{ idx: number }>(
      `SELECT idx FROM (
      SELECT id,(row_number() OVER (ORDER BY created_at,id)-1)::int AS idx FROM ${table} WHERE ${visible}
    ) ranked WHERE id=ANY($1::text[]) ORDER BY idx`,
      [ids],
    );
    positions = order.rows.map((r) => r.idx);
  }
  return { rows, removed, positions };
}

function validTime(value: string) {
  return (
    /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

export function readCatalogDelta(
  pool: Pool,
  windowSize: number,
  since?: string,
  epoch?: string,
  uploadersSince?: string,
): Promise<CatalogDelta> {
  return readSnapshot(pool, async (client) => {
    const meta = await catalogMeta(client);
    const reset = {
      mode: "reset" as const,
      epoch: meta.epoch,
      version: meta.version,
    };
    if (
      epoch !== meta.epoch ||
      !since ||
      !/^(0|[1-9]\d{0,18})$/.test(since) ||
      BigInt(since) > BigInt(meta.version) ||
      (uploadersSince !== undefined &&
        (!validTime(uploadersSince) ||
          !meta.uploadersUpdatedAt ||
          Date.parse(uploadersSince) > Date.parse(meta.uploadersUpdatedAt)))
    )
      return reset;

    let changes: Change[] = [];
    if (since !== meta.version) {
      // 回滚可能消耗序号。除初始版本 0 外，游标必须对应实际提交过的日志。
      const history = await client.query<Change>(
        `SELECT id::text AS id,entity,entity_id,action,before->>'status' AS previous
         FROM audit_log WHERE id >= $1::bigint ORDER BY audit_log.id LIMIT $2`,
        [since, windowSize + 2],
      );
      changes = history.rows;
      if (since !== "0" && changes.shift()?.id !== since) return reset;
    }
    if (
      changes.length > windowSize ||
      changes.some(
        (c) =>
          c.entity !== "video" &&
          (c.action === "delete" || c.action === "revert"),
      )
    )
      return reset;

    const songs = await changedRows(client, changes, "song");
    const videos = await changedRows(client, changes, "video");
    const categories = changes.some((c) => c.entity === "category")
      ? (
          await client.query(
            `SELECT ${categoryColumns} FROM categories ORDER BY id`,
          )
        ).rows.map(toCategory)
      : null;
    // 演唱者和分类一样整张表重发：行数少，客户端直接替换
    const artists = changes.some((c) => c.entity === "artist")
      ? (
          await client.query(`SELECT ${artistColumns} FROM artists ORDER BY id`)
        ).rows.map(toArtist)
      : null;
    const upsertedVideos = videos.rows.map(toVideo);
    const mids = upsertedVideos.flatMap((v) =>
      v.uploaderMid === null ? [] : [v.uploaderMid],
    );
    const uploaders =
      !mids.length && (uploadersSince ?? null) === meta.uploadersUpdatedAt
        ? []
        : (
            await client.query(
              `SELECT ${uploaderColumns} FROM uploaders
       WHERE mid=ANY($1::bigint[]) OR $2::timestamptz IS NULL OR updated_at>$2 ORDER BY mid`,
              [mids, uploadersSince ?? null],
            )
          ).rows.map(toUploader);
    return {
      mode: "delta" as const,
      ...meta,
      upsertedSongs: songs.rows.map(toSong),
      removedSongIds: songs.removed,
      songPositions: songs.positions,
      upsertedVideos,
      removedVideoIds: videos.removed,
      videoPositions: videos.positions,
      categories,
      artists,
      uploaders,
    };
  });
}
