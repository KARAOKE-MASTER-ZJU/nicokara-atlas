import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import * as repository from "./repository.js";
import type { HistoryRow } from "./admin-audit.js";
import { recordField } from "./revert-plan.js";
import type {
  Entity,
  EntryResult,
  Field,
  Initial,
  Records,
  Snapshot,
  Conflict,
} from "./revert-plan.js";

const identity = (entity: Entity, state: Snapshot | null) => {
  if (!state) return null;
  if (entity === "song")
    return typeof state.externalRef === "string"
      ? "song:" + state.externalRef
      : null;
  return JSON.stringify([state.bvid, String(state.cid)]);
};

interface Attachment {
  id: string;
  songId: string | null;
  status: string;
}

/** 收集所选对象及其引用。复查收藏、偏好和报错，避免撤回新建时被外键连带删除。 */
export async function catalogFacts(db: PoolClient, history: HistoryRow[]) {
  const initial: Initial = new Map();
  const categories = new Set<string>(),
    songIds = new Set<string>(),
    bvids = new Set<string>(),
    refs = new Set<string>();
  for (const row of history) {
    if (row.entity === "category" || row.entity === "artist") continue;
    initial.set(row.entity_id, { entity: row.entity, value: null });
    if (row.entity === "song") songIds.add(row.entity_id);
    for (const state of [row.before, row.after]) {
      if (typeof state?.songId === "string") songIds.add(state.songId);
      for (const id of (state?.categoryIds as string[] | undefined) ?? [])
        categories.add(id);
      if (typeof state?.bvid === "string") bvids.add(state.bvid);
      if (typeof state?.externalRef === "string") refs.add(state.externalRef);
    }
  }
  const ids = [...initial.keys()];
  for (const entity of ["song", "video"] as const) {
    const snapshots = await repository.revertSnapshots(db, entity, ids);
    for (const snapshot of snapshots)
      initial.set(snapshot.id, { entity, value: snapshot });
  }
  const present = await repository.existingCategories(db, [...categories]);
  const songs = await db.query<{ id: string; status: string }>(
    "SELECT id,status FROM songs WHERE id=ANY($1::text[])",
    [[...songIds]],
  );
  const videos = await db.query<Attachment>(
    `SELECT id,song_id AS "songId",status FROM videos WHERE song_id=ANY($1::text[]) OR id=ANY($2::text[])`,
    [[...songIds], ids],
  );
  const protectedRows = await db.query<{ id: string; kind: string }>(
    `
    SELECT coalesce(song_id,video_id) AS id,'收藏' AS kind FROM user_favorites WHERE song_id=ANY($1) OR video_id=ANY($1)
    UNION SELECT song_id,'资源偏好' FROM user_resource_preferences WHERE song_id=ANY($1)
    UNION SELECT video_id,'资源偏好' FROM user_resource_preferences WHERE video_id=ANY($1)
    UNION SELECT video_id,'报错' FROM reports WHERE video_id=ANY($1)`,
    [ids],
  );
  const references = new Map<string, string[]>();
  for (const { id, kind } of protectedRows.rows)
    references.set(id, [...(references.get(id) ?? []), kind]);
  const holders = new Map<string, string>();
  const occupiedSongs = await db.query(
    "SELECT id,external_ref FROM songs WHERE external_ref=ANY($1::text[])",
    [[...refs]],
  );
  for (const row of occupiedSongs.rows)
    holders.set("song:" + row.external_ref, row.id);
  const occupiedVideos = await db.query(
    "SELECT id,bvid,cid FROM videos WHERE bvid=ANY($1::text[])",
    [[...bvids]],
  );
  for (const row of occupiedVideos.rows)
    holders.set(identity("video", row)!, row.id);
  return {
    initial,
    present,
    songs: new Map(songs.rows.map((s) => [s.id, s.status])),
    videos: new Map(videos.rows.map((video) => [video.id, video])),
    references,
    holders,
  };
}
type Facts = Awaited<ReturnType<typeof catalogFacts>>;

function earlierStep(...keys: (string | undefined)[]) {
  return keys
    .filter((key): key is string => key !== undefined)
    .reduce<string | undefined>(
      (earliest, key) =>
        !earliest || BigInt(key.split("/")[0]) < BigInt(earliest.split("/")[0])
          ? key
          : earliest,
      undefined,
    );
}

/** 在整批预计得到的曲库上判断依赖。同批能腾出的编号或能移走的资源不会造成误报。 */
export function catalogConflicts(records: Records, facts: Facts) {
  const conflicts = new Map<string, Conflict>();
  const block = (
    key: string | undefined,
    reason: string,
    references: string[],
  ) => {
    if (!key) return;
    const previous = conflicts.get(key);
    if (previous) {
      (previous.references ??= []).push(...references);
      if (!previous.reason.split("。").includes(reason))
        previous.reason += "。" + reason;
    } else {
      conflicts.set(key, { reason, references });
    }
  };
  const songs = new Map(facts.songs);
  const videos = new Map(facts.videos);
  const holders = new Map(facts.holders);
  for (const record of records.values()) {
    if (record.entity === "song") {
      if (record.value) songs.set(record.id, String(record.value.status));
      else songs.delete(record.id);
    } else if (record.value) {
      videos.set(record.id, {
        id: record.id,
        status: String(record.value.status),
        songId: record.value.songId as string | null,
      });
    } else videos.delete(record.id);
    const previous = identity(record.entity, record.initial);
    if (
      previous &&
      previous !== identity(record.entity, record.value) &&
      holders.get(previous) === record.id
    )
      holders.delete(previous);
    const refs = facts.references.get(record.id) ?? [];
    if (record.removedBy && refs.length)
      block(record.removedBy, "删除会影响现有的" + refs.join("、"), refs);
    if (
      record.entity === "video" &&
      record.initial?.songId &&
      record.value &&
      record.value.songId !== record.initial.songId &&
      refs.includes("资源偏好")
    )
      block(
        record.writers.get("songId") ?? record.writers.get(recordField),
        "换歌会清掉已有的资源偏好",
        [String(record.initial.songId)],
      );
  }
  // 不同记录争同一身份时，保留现有占用者。都在申请恢复时，先判断时间较近的删除。
  const restored = [...records.values()]
    .filter((record) => record.value && record.writers.has(recordField))
    .sort((a, b) =>
      BigInt(a.writers.get(recordField)!.split("/")[0]) >
      BigInt(b.writers.get(recordField)!.split("/")[0])
        ? -1
        : 1,
    );
  for (const record of restored) {
    const key = identity(record.entity, record.value);
    if (!key) continue;
    const other = holders.get(key);
    if (other && other !== record.id)
      block(
        record.writers.get(recordField),
        record.entity === "video"
          ? "资源的 (bvid, cid) 已被占用"
          : "歌曲的外部编号已被占用",
        [other],
      );
    else holders.set(key, record.id);
  }
  for (const video of videos.values()) {
    if (!video.songId) continue;
    const song = records.get(video.songId),
      resource = records.get(video.id);
    const link =
      resource?.writers.get("songId") ?? resource?.writers.get(recordField);
    if (!songs.has(video.songId)) {
      if (song?.removedBy) block(song.removedBy, "歌曲仍挂有资源", [video.id]);
      else block(link, "原歌曲已不存在", [video.songId]);
    } else if (
      song?.removedBy &&
      facts.videos.get(video.id)?.songId === song.id &&
      !link
    ) {
      block(song.removedBy, "旧记录仍被资源引用", [video.id]);
    } else if (
      songs.get(video.songId) === "excluded" &&
      video.status !== "rejected"
    ) {
      block(
        earlierStep(
          link,
          resource?.writers.get("status"),
          song?.writers.get("status") ?? song?.writers.get(recordField),
        ),
        "可见资源不能挂到已排除的歌曲",
        [video.songId, video.id],
      );
    }
  }
  for (const problem of conflicts.values())
    problem.references = [...new Set(problem.references)].sort();
  return conflicts;
}

/** 给仍被资源引用的歌曲找到可选入下一批的原始挂载操作，以整批倒推后的引用为准。 */
export async function explainBlockedAttachments(
  db: PoolClient,
  items: EntryResult[],
) {
  const fields = new Map<string, Field>();
  const links: { origin: string; song: string; video: string }[] = [];
  const undone: string[] = [];
  for (const item of items) {
    if (
      item.entity === "video" &&
      item.fields.some(
        (field) =>
          field.outcome === "wouldRevert" &&
          (field.field === "songId" || field.field === recordField),
      )
    ) {
      undone.push(item.auditId);
    }
    if (item.entity !== "song") continue;
    const field = item.fields.find(
      (field) =>
        field.field === recordField &&
        field.before === null &&
        field.outcome === "skipped",
    );
    if (!field?.references) continue;
    for (const video of field.references) {
      if (video.startsWith("v_"))
        links.push({ origin: item.auditId, song: item.entityId, video });
    }
    fields.set(item.auditId, field);
  }
  if (!links.length) return;
  // 取每个资源最近仍有效的挂载变更。新建和删除也划分记录的生命周期，
  // 后来即使又用了同一个 ID，也不会指回上一条记录的挂载。
  const result = await db.query<{
    origin: string;
    blocker: NonNullable<Conflict["blockedBy"]>;
  }>(
    `SELECT DISTINCT ON (link.origin) link.origin, jsonb_build_object(
       'auditId',a.id::text,'actor',a.actor,'at',a.at,'before',a.before->'songId','after',a.after->'songId') AS blocker
     FROM jsonb_to_recordset($1::jsonb) AS link(origin text,song text,video text)
     CROSS JOIN LATERAL (
       SELECT id,actor,at,before,after FROM audit_log log
       WHERE log.entity='video' AND log.entity_id=link.video AND log.action IN ('create','update','delete')
         AND (log.action<>'update' OR log.before->>'songId' IS DISTINCT FROM log.after->>'songId')
         AND log.id<>ALL($2::bigint[])
         AND NOT EXISTS (
           SELECT 1 FROM audit_revert_fields f WHERE f.audit_id=log.id AND f.outcome='applied'
             AND f.field=CASE WHEN log.action='update' THEN 'songId' ELSE 'record' END)
       ORDER BY log.id DESC LIMIT 1
     ) a
     WHERE a.after->>'songId'=link.song ORDER BY link.origin,a.id DESC`,
    [JSON.stringify(links), undone],
  );
  for (const { origin, blocker } of result.rows)
    fields.get(origin)!.blockedBy = blocker;
}

function insertionExtras(entity: Entity, state: Snapshot) {
  const extra: Snapshot = { created_by: state.createdBy ?? null };
  if (state.createdAt) extra.created_at = state.createdAt;
  if (entity === "song") extra.external_ref = state.externalRef;
  else {
    extra.reviewed_by = state.reviewedBy ?? null;
    extra.checked_at = state.checkedAt ?? null;
    extra.unavailable_reason = state.unavailableReason ?? null;
  }
  return extra;
}

/** 先释放本批要移除的身份，再建歌曲、挂资源。每个对象共用一条反向日志，净值相同也留下来源。 */
export async function writeCatalog(
  db: PoolClient,
  records: Records,
  actor: string,
  batchId: string,
) {
  const audit: repository.AuditEntry[] = [];
  const changed = [...records.values()].filter(
    (record) => record.accepted.size,
  );
  for (const entity of ["video", "song"] as const)
    for (const record of changed)
      if (record.entity === entity && record.removedBy)
        await repository.deleteOne(db, record.entity, record.id);
  for (const entity of ["song", "video"] as const) {
    for (const record of changed) {
      if (entity !== record.entity) continue;
      const state = record.value;
      if (state) {
        const insert = !record.initial || !!record.removedBy;
        if (insert)
          await repository.insertOne(
            db,
            entity,
            record.id,
            state,
            insertionExtras(entity, state),
          );
        else {
          const edits = Object.fromEntries(
            Object.entries(state).filter(
              ([k, v]) =>
                !isDeepStrictEqual(record.initial?.[k], v) && k !== "updatedAt",
            ),
          );
          // 原歌曲若在本批中删除又以原 ID 恢复，外键已经把现有挂载清空，需显式挂回。
          const formerSong = record.initial?.songId;
          if (
            entity === "video" &&
            typeof formerSong === "string" &&
            records.get(formerSong)?.removedBy
          ) {
            edits.songId = state.songId;
          }
          if (Object.keys(edits).length) {
            const reviewed = entity === "video" && "status" in edits;
            await repository.updateOne(
              db,
              entity,
              record.id,
              edits,
              reviewed ? { reviewed_by: actor } : {},
            );
            if (reviewed && edits.status === "rejected")
              await repository.resolveReports(db, [record.id], actor);
          }
        }
        if (
          entity === "song" &&
          (insert ||
            !isDeepStrictEqual(record.initial?.categoryIds, state.categoryIds))
        ) {
          await repository.replaceCategories(
            db,
            record.id,
            state.categoryIds as string[],
          );
        }
      }
      const after = state
        ? {
            ...(await repository.readOne(db, entity, record.id)),
            ...(await repository.restorationData(db, entity, record.id)),
          }
        : null;
      audit.push({
        actor,
        action: "revert",
        entity,
        id: record.id,
        before: record.initial,
        after,
        reverts:
          record.accepted.size === 1 ? [...record.accepted.keys()][0] : null,
        batchId,
      });
    }
  }
  for (const { id, entity_id } of await repository.writeAudits(db, audit)) {
    for (const fields of records.get(entity_id)!.accepted.values())
      for (const field of fields) {
        field.outcome = "applied";
        field.reverseId = id;
      }
  }
}
