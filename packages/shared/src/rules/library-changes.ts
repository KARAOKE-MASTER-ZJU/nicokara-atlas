import type { LibraryRecords } from "./backup-data.js";

export type LibraryGroup = keyof LibraryRecords;
export type FieldValue = { readonly value?: unknown };
export type ChangedField = {
  readonly field: string;
  readonly before: FieldValue;
  readonly after: FieldValue;
};
type RecordValue = { readonly id: string };
type ChangeKey = { readonly group: LibraryGroup; readonly id: string };

export type LibraryChange = ChangeKey &
  (
    | { readonly type: "add"; readonly after: RecordValue }
    | { readonly type: "remove"; readonly before: RecordValue }
    | { readonly type: "update"; readonly fields: readonly ChangedField[] }
  );

export interface LibraryConflict extends ChangeKey {
  readonly field: string | null;
  readonly before: FieldValue;
  readonly local: FieldValue;
  readonly remote: FieldValue;
}

export type LibraryDelta = {
  [Group in LibraryGroup]: {
    upsert: LibraryRecords[Group][number][];
    remove: string[];
    order?: string[];
  };
};

type JsonRecord = RecordValue & Record<string, unknown>;
type RecordDelta = {
  upsert: readonly RecordValue[];
  remove: string[];
  order?: string[];
};
type ComparableRecords = Omit<LibraryRecords, "tags"> & {
  readonly tags: readonly (LibraryRecords["tags"][number] & {
    readonly userEdited?: unknown;
    readonly sidebarScope?: unknown;
    readonly sidebarGroup?: unknown;
  })[];
};

// Shared browser/server change protocol. IDs identify records; fields are compared by value.
const groups = ["tags", "tracks", "versions", "videos"] as const;
const own = (value: object, key: PropertyKey) =>
  Object.prototype.hasOwnProperty.call(value, key);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const managedTag = (group: LibraryGroup, id: string) =>
  (group === "tracks" && id === "unrecorded") ||
  (group === "videos" && id.startsWith("uploader-"));
function record(group: LibraryGroup, item: RecordValue) {
  const result = clone(item) as JsonRecord;
  if (Array.isArray(result.tagIds))
    result.tagIds = [
      ...new Set(
        (result.tagIds as string[]).filter((id) => !managedTag(group, id)),
      ),
    ].sort();
  if (group === "videos") delete result.reviewEligible;
  return result;
}
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equal(v, b[i]))
    );
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        own(b, key) &&
        equal(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    )
  );
}
function diff(base: LibraryRecords, next: ComparableRecords) {
  const changes: LibraryChange[] = [];
  for (const group of groups) {
    const manuallyArranged = new Set(
      next.tags
        .filter(
          (item) => item.userEdited || item.sidebarScope || item.sidebarGroup,
        )
        .map((item) => item.id),
    );
    const editable = (item: RecordValue) =>
      group !== "tags" ||
      (item.id !== "unrecorded" && !item.id.startsWith("uploader-")) ||
      manuallyArranged.has(item.id);
    const before = new Map(
      base[group]
        .filter(editable)
        .map((item) => [item.id, record(group, item)]),
    );
    const after = new Map(
      next[group]
        .filter(editable)
        .map((item) => [item.id, record(group, item)]),
    );
    for (const [id, item] of before) {
      if (!after.has(id)) {
        changes.push({ group, id, type: "remove", before: clone(item) });
        continue;
      }
      const nextItem = after.get(id)!;
      const fields: ChangedField[] = [];
      for (const field of new Set([
        ...Object.keys(item),
        ...Object.keys(nextItem),
      ])) {
        if (
          field === "id" ||
          (equal(item[field], nextItem[field]) &&
            own(item, field) === own(nextItem, field))
        )
          continue;
        fields.push({
          field,
          before: own(item, field) ? { value: clone(item[field]) } : {},
          after: own(nextItem, field) ? { value: clone(nextItem[field]) } : {},
        });
      }
      if (fields.length) changes.push({ group, id, type: "update", fields });
    }
    for (const [id, item] of after)
      if (!before.has(id))
        changes.push({ group, id, type: "add", after: clone(item) });
  }
  return changes;
}
function validate(input: unknown): asserts input is readonly LibraryChange[] {
  const changes = input as LibraryChange[];
  const seen = new Set();
  if (!Array.isArray(changes) || changes.length > 100000)
    throw new Error("变更列表无效");
  for (const change of changes) {
    if (
      !change ||
      !groups.includes(change.group) ||
      typeof change.id !== "string" ||
      !change.id ||
      !["add", "remove", "update"].includes(change.type)
    )
      throw new Error("变更记录无效");
    const key = JSON.stringify([change.group, change.id]);
    if (seen.has(key)) throw new Error("变更记录重复");
    seen.add(key);
    if (change.type !== "update") {
      const item = change.type === "add" ? change.after : change.before;
      if (!item || item.id !== change.id) throw new Error("变更记录 ID 不匹配");
    } else {
      const fields = new Set();
      if (!Array.isArray(change.fields) || !change.fields.length)
        throw new Error("缺少字段变更");
      for (const entry of change.fields) {
        if (
          !entry ||
          typeof entry.field !== "string" ||
          !entry.field ||
          ["id", "__proto__", "constructor", "prototype"].includes(
            entry.field,
          ) ||
          fields.has(entry.field) ||
          !entry.before ||
          !entry.after ||
          typeof entry.before !== "object" ||
          typeof entry.after !== "object"
        )
          throw new Error("字段变更无效");
        fields.add(entry.field);
      }
    }
  }
}
function apply<T extends LibraryRecords>(
  current: T,
  changes: readonly LibraryChange[],
) {
  validate(changes);
  const data = clone(current),
    conflicts: LibraryConflict[] = [];
  const records: Record<LibraryGroup, readonly RecordValue[]> = data;
  const maps = Object.fromEntries(
    groups.map((group) => [
      group,
      new Map(records[group].map((item) => [item.id, item as JsonRecord])),
    ]),
  ) as Record<LibraryGroup, Map<string, JsonRecord>>;
  for (const change of changes) {
    const map = maps[change.group],
      item = map.get(change.id);
    const issue = (
      field: string | null,
      before: FieldValue,
      local: FieldValue,
      remote: FieldValue,
    ) =>
      conflicts.push({
        group: change.group,
        id: change.id,
        field,
        before,
        local,
        remote,
      });
    if (change.type === "add") {
      if (!item) map.set(change.id, clone(change.after) as JsonRecord);
      else if (
        !equal(record(change.group, item), record(change.group, change.after))
      )
        issue(null, {}, { value: change.after }, { value: item });
    } else if (change.type === "remove") {
      if (
        item &&
        !equal(record(change.group, item), record(change.group, change.before))
      )
        issue(null, { value: change.before }, {}, { value: item });
      else map.delete(change.id);
    } else if (!item) issue(null, {}, { value: change }, {});
    else
      for (const entry of change.fields) {
        const comparable =
          entry.field === "tagIds" ? record(change.group, item) : item;
        const remote = own(comparable, entry.field)
          ? { value: comparable[entry.field] }
          : {};
        if (equal(remote, entry.after)) continue; // A lost response/repeated submission is harmless.
        if (!equal(remote, entry.before)) {
          issue(entry.field, entry.before, entry.after, remote);
          continue;
        }
        if (own(entry.after, "value")) {
          const value = clone(entry.after.value);
          item[entry.field] =
            entry.field === "tagIds" && Array.isArray(value)
              ? [
                  ...value,
                  ...((item.tagIds || []) as string[]).filter((id) =>
                    managedTag(change.group, id),
                  ),
                ]
              : value;
        } else delete item[entry.field];
      }
  }
  for (const group of groups) records[group] = [...maps[group].values()];
  return { data, conflicts };
}
// Transport exact server records, including derived fields, without resending the entire library.
function delta(base: LibraryRecords, next: LibraryRecords): LibraryDelta {
  const result = {} as Record<LibraryGroup, RecordDelta>;
  for (const group of groups) {
    const previous = new Map(base[group].map((item) => [item.id, item]));
    const ids = new Set(next[group].map((item) => item.id));
    result[group] = {
      upsert: next[group].filter((item) => !equal(previous.get(item.id), item)),
      remove: base[group]
        .filter((item) => !ids.has(item.id))
        .map((item) => item.id),
    };
    const natural = base[group]
      .filter((item) => ids.has(item.id))
      .map((item) => item.id)
      .concat(
        next[group]
          .filter((item) => !previous.has(item.id))
          .map((item) => item.id),
      );
    const order = next[group].map((item) => item.id);
    if (!equal(natural, order)) result[group].order = order;
  }
  return clone(result) as LibraryDelta;
}
function applyDelta<T extends LibraryRecords>(base: T, input: unknown): T {
  const delta = input as Record<LibraryGroup, RecordDelta>;
  const result = clone(base);
  const records: Record<LibraryGroup, readonly RecordValue[]> = result;
  for (const group of groups) {
    if (
      !delta[group] ||
      !Array.isArray(delta[group].upsert) ||
      !Array.isArray(delta[group].remove)
    )
      throw new Error("同步增量结果无效");
    const items = new Map(records[group].map((item) => [item.id, item]));
    for (const id of delta[group].remove) items.delete(id);
    for (const item of delta[group].upsert) items.set(item.id, clone(item));
    if (delta[group].order) {
      const order = delta[group].order;
      if (
        !Array.isArray(order) ||
        order.length !== items.size ||
        new Set(order).size !== items.size ||
        order.some((id) => !items.has(id))
      )
        throw new Error("同步增量顺序无效");
      records[group] = order.map((id) => items.get(id)!);
    } else records[group] = [...items.values()];
  }
  return result;
}

export { diff, apply, equal, validate, delta, applyDelta };
