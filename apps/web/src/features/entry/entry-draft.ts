import { isRecord } from "../../services/api/http.ts";

interface EntryDraft {
  title: string;
  performer: string;
  project: string;
  group: string;
}

export function restoreEntryDraft(owner?: string): EntryDraft | undefined {
  if (!owner) return;
  try {
    const data: unknown = JSON.parse(
      sessionStorage.getItem("atlas-entry:" + owner) ?? "null",
    );
    if (!isRecord(data)) return;
    const { title, performer, project, group } = data;
    if (
      typeof title === "string" &&
      typeof performer === "string" &&
      typeof project === "string" &&
      typeof group === "string"
    )
      return { title, performer, project, group };
  } catch {
    /* The form still works without browser storage. */
  }
}

export function storeEntryDraft(
  owner: string | undefined,
  draft: EntryDraft | null,
) {
  if (!owner) return;
  const key = "atlas-entry:" + owner;
  try {
    if (draft && Object.values(draft).some(Boolean))
      sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    /* Keep editing in memory when storage is unavailable. */
  }
}
