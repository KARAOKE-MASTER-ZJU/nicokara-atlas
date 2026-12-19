import { isDeepStrictEqual } from "node:util";
import { isSnapshotField } from "./repository.js";
import type { HistoryRow } from "./admin-audit.js";

export type Entity = "song" | "video";
export type Snapshot = Record<string, unknown>;
type State = Snapshot | null;
export const recordField = "record";
const catPrefix = "category:";
const unsupported = {
  category: "分类操作不支持撤回，请手动调整",
  artist: "演唱者操作不支持撤回，请手动调整",
};

interface Difference {
  field: string;
  before: unknown;
  after: unknown;
  reason?: string;
}
interface Blocker {
  auditId: string;
  actor: string;
  at: string;
  before: unknown;
  after: unknown;
}
export interface Conflict {
  reason: string;
  blockedBy?: Blocker;
  references?: string[];
}
export interface Field extends Difference {
  current: unknown;
  target: unknown;
  outcome: "wouldRevert" | "applied" | "alreadyReverted" | "skipped";
  blockedBy?: Blocker;
  references?: string[];
  previousBatchId?: string;
  reverseId?: string;
}
export interface EntryResult {
  auditId: string;
  entity: HistoryRow["entity"];
  entityId: string;
  outcome: string;
  fields: Field[];
  reason?: string;
  warning?: string;
}
export interface PlannedRecord {
  entity: Entity;
  id: string;
  initial: State;
  value: State;
  barriers: Map<string, Blocker>;
  // 最后一次推导出该字段目标值的原操作，约束冲突时只停在这一步。
  writers: Map<string, string>;
  removedBy?: string;
  accepted: Map<string, Field[]>;
}
export type Initial = Map<string, { entity: Entity; value: State }>;
export type Records = Map<string, PlannedRecord>;

const categories = (state: State): string[] =>
  (state?.categoryIds as string[] | undefined) ?? [];

function fieldValue(state: State, field: string): unknown {
  if (field === recordField) {
    if (!state) return null;
    const { updatedAt: _, ...data } = state;
    return data;
  }
  if (field.startsWith(catPrefix))
    return categories(state).includes(field.slice(catPrefix.length));
  return state && Object.hasOwn(state, field) ? (state[field] ?? null) : null;
}

/** 分类逐对比较。删除歌曲时将恢复歌曲和挂回每个分类分开，分类缺失只影响那一对。 */
function differences(row: HistoryRow, entity: Entity): Difference[] {
  const { before, after } = row;
  const fields: Difference[] = [];
  const wholeRecord = !before || !after;
  if (wholeRecord) {
    const snapshot = before ?? after!;
    const data = Object.fromEntries(
      Object.entries(snapshot).filter(
        ([key]) => key !== "updatedAt" && isSnapshotField(entity, key),
      ),
    );
    fields.push({
      field: recordField,
      before: before ? data : null,
      after: after ? data : null,
    });
  }
  for (const key of new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ])) {
    const supported = isSnapshotField(entity, key);
    if (
      supported &&
      (wholeRecord ||
        key === "id" ||
        key === "updatedAt" ||
        key === "categoryIds")
    )
      continue;
    if (!wholeRecord && isDeepStrictEqual(before?.[key], after?.[key]))
      continue;
    // 旧字段若恰好与整条记录或分类挂载同名，批次记录仍可分别标记它们。
    const reserved =
      key === recordField ||
      key.startsWith(catPrefix) ||
      key.startsWith("snapshot:");
    fields.push({
      field: !supported && reserved ? "snapshot:" + key : key,
      before: before?.[key] ?? null,
      after: after?.[key] ?? null,
      ...(!supported && { reason: "当前版本不支持快照字段 " + key }),
    });
  }
  if (!before || entity !== "song") return fields;
  const oldIds = new Set(categories(before)),
    newIds = new Set(categories(after));
  for (const id of new Set([...oldIds, ...newIds])) {
    if (oldIds.has(id) !== newIds.has(id))
      fields.push({
        field: catPrefix + id,
        before: oldIds.has(id),
        after: newIds.has(id),
      });
  }
  return fields;
}

function stop(record: PlannedRecord, delta: Difference, row: HistoryRow) {
  if (!record.barriers.has(delta.field))
    record.barriers.set(delta.field, {
      auditId: row.id,
      actor: row.actor,
      at: row.at,
      before: delta.before,
      after: delta.after,
    });
}

function conflictFor(
  record: PlannedRecord,
  change: Difference,
  row: HistoryRow,
  present: Set<string>,
): Conflict | undefined {
  if (
    change.field.startsWith(catPrefix) &&
    !present.has(change.field.slice(catPrefix.length))
  )
    return { reason: "分类已不存在" };
  const lifetime = record.barriers.get(recordField);
  let blocker = record.barriers.get(change.field);
  if (change.field === recordField)
    blocker = record.barriers.values().next().value;
  else if (
    lifetime &&
    (!blocker || BigInt(lifetime.auditId) > BigInt(blocker.auditId))
  )
    blocker = lifetime;
  if (change.field === recordField && row.action === "delete" && record.value)
    return {
      reason: "原 ID 已被占用",
      references: [record.id],
      ...(blocker ? { blockedBy: blocker } : {}),
    };
  if (blocker) return { reason: "有后续修改需要保留", blockedBy: blocker };
  if (change.field === recordField) {
    const snapshot = (change.after ?? change.before) as Snapshot;
    if (!row.after) {
      if (
        (row.entity === "song" && !Object.hasOwn(snapshot, "externalRef")) ||
        (row.entity === "video" && (!snapshot.bvid || !snapshot.cid))
      )
        return { reason: "删除快照缺少恢复身份所需的标识" };
    } else if (
      !record.value ||
      Object.entries(snapshot).some(([key, value]) =>
        key === "categoryIds"
          ? !isDeepStrictEqual(
              [...categories(record.value)].sort(),
              categories(snapshot)
                .filter((id) => present.has(id))
                .sort(),
            )
          : !isDeepStrictEqual(record.value?.[key], value),
      )
    ) {
      return { reason: "当前记录与新建快照不符" };
    }
  } else if (
    !record.value ||
    !isDeepStrictEqual(fieldValue(record.value, change.field), change.after)
  ) {
    return { reason: "当前值与这次修改后的值不符" };
  }
}

function rewind(
  record: PlannedRecord,
  change: Difference,
  row: HistoryRow,
  key: string,
) {
  if (change.field === recordField) {
    if (record.initial && !row.before) record.removedBy ??= key;
    record.value = change.before
      ? {
          ...(change.before as Snapshot),
          ...(row.entity === "song" ? { categoryIds: [] } : {}),
        }
      : null;
    record.writers.clear();
  } else if (change.field.startsWith(catPrefix)) {
    const id = change.field.slice(catPrefix.length);
    const ids = new Set(categories(record.value));
    if (change.before) ids.add(id);
    else ids.delete(id);
    record.value = { ...record.value, categoryIds: [...ids].sort() };
  } else {
    record.value = { ...record.value, [change.field]: change.before };
  }
  record.writers.set(change.field, key);
}

function outcome(fields: Field[]) {
  const skipped = fields.some((field) => field.outcome === "skipped");
  if (fields.some((field) => field.outcome === "wouldRevert"))
    return skipped ? "partial" : "wouldRevert";
  return skipped ? "skipped" : "alreadyReverted";
}

/** 按日志倒序逐字段倒推。只越过以前成功撤掉的字段，未选中的编辑即使值相同也会挡住较早的修改。 */
export function planHistory(
  history: HistoryRow[],
  selected: Set<string>,
  initial: Initial,
  present: Set<string>,
  conflicts: Map<string, Conflict>,
) {
  const records: Records = new Map();
  for (const [id, item] of initial)
    records.set(id, {
      entity: item.entity,
      id,
      initial: item.value,
      value: item.value,
      barriers: new Map(),
      writers: new Map(),
      accepted: new Map(),
    });
  const items: EntryResult[] = [];
  for (const row of history) {
    const picked = selected.has(row.id);
    const item: EntryResult = {
      auditId: row.id,
      entity: row.entity,
      entityId: row.entity_id,
      outcome: "unsupported",
      fields: [],
    };
    if (picked) items.push(item);
    if (row.entity === "category" || row.entity === "artist") {
      item.reason = unsupported[row.entity];
      continue;
    }
    const record = records.get(row.entity_id)!;
    if (picked && row.action === "delete")
      item.warning = "删除时连带清掉的收藏、资源偏好和报错无法从曲库快照恢复。";
    let structuralConflict: Conflict | undefined;
    for (const delta of differences(row, record.entity)) {
      if (delta.reason) {
        if (picked)
          item.fields.push({
            ...delta,
            current: null,
            target: null,
            outcome: "skipped",
          });
        continue;
      }
      const prior = row.applied[delta.field];
      if (!picked) {
        if (!prior) stop(record, delta, row);
        continue;
      }
      const field: Field = {
        ...delta,
        current: fieldValue(record.initial, delta.field),
        target: null,
        outcome: "wouldRevert",
      };
      item.fields.push(field);
      if (prior) {
        Object.assign(field, {
          outcome: "alreadyReverted",
          previousBatchId: prior.batchId,
          reverseId: prior.reverseId,
        });
        continue;
      }
      const key = row.id + "/" + delta.field;
      const problem =
        structuralConflict ??
        conflicts.get(key) ??
        conflictFor(record, delta, row, present);
      if (problem) {
        Object.assign(field, { outcome: "skipped" }, problem);
        if (delta.field === recordField) structuralConflict = problem;
        stop(record, delta, row);
        continue;
      }
      rewind(record, delta, row, key);
      const accepted = record.accepted.get(row.id) ?? [];
      accepted.push(field);
      record.accepted.set(row.id, accepted);
    }
    if (picked) item.outcome = outcome(item.fields);
  }
  for (const item of items) {
    const record = records.get(item.entityId);
    if (record)
      for (const field of item.fields)
        field.target = fieldValue(record.value, field.field);
  }
  return { records, items };
}
