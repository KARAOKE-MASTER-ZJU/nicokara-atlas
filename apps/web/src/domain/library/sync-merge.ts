import { validateLibrary } from "@atlas/shared/rules/backup-data";
import { apply, diff, equal } from "@atlas/shared/rules/library-changes";
import type { LibraryConflict } from "@atlas/shared/rules/library-changes";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { draftFrom } from "./document.ts";

export type ConflictChoice = {
  readonly use: "local" | "remote";
  readonly local: LibraryConflict["local"];
  readonly remote: LibraryConflict["remote"];
};

export const conflictKey = ({ group, id, field }: LibraryConflict) =>
  JSON.stringify([group, id, field]);

export function libraryMerge(
  base: CatalogSnapshot,
  local: CatalogSnapshot,
  remote: CatalogSnapshot,
) {
  const { data, conflicts } = apply(remote, diff(base, local));
  return {
    data,
    conflicts: conflicts.map((issue) => {
      if (issue.field !== null) return issue;
      const record = local[issue.group].find((item) => item.id === issue.id);
      return { ...issue, local: record ? { value: record } : {} };
    }),
  };
}

export function resolveLibraryMerge(
  base: CatalogSnapshot,
  local: CatalogSnapshot,
  remote: CatalogSnapshot,
  choices: ReadonlyMap<string, ConflictChoice>,
) {
  const { data, conflicts } = libraryMerge(base, local, remote);
  if (
    choices.size !== conflicts.length ||
    conflicts.some((issue) => {
      const choice = choices.get(conflictKey(issue));
      return (
        !choice ||
        !equal(choice.local, issue.local) ||
        !equal(choice.remote, issue.remote)
      );
    })
  )
    throw new Error("冲突内容已有更新，请关闭并重新打开处理界面");

  const draft = draftFrom(data);
  for (const issue of conflicts) {
    if (choices.get(conflictKey(issue))?.use !== "local") continue;
    const records = draft[issue.group] as unknown as {
      id: string;
      [field: string]: unknown;
    }[];
    const index = records.findIndex((item) => item.id === issue.id);
    const value = issue.local;
    if (issue.field === null) {
      if (!Object.hasOwn(value, "value")) {
        if (index >= 0) records.splice(index, 1);
      } else {
        const row = structuredClone(value.value) as { id: string };
        if (index < 0) records.push(row);
        else records[index] = row;
      }
    } else {
      const record = records[index];
      if (!record) throw new Error("冲突记录已不存在，请重新核对");
      if (Object.hasOwn(value, "value"))
        record[issue.field] = structuredClone(value.value);
      else delete record[issue.field];
    }
  }
  return validateLibrary(draft);
}
