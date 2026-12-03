import { append } from "@atlas/shared/rules/import-review";
import type { CatalogSnapshot, Tag } from "@/domain/catalog/model.ts";
import type { EditingSong, LibraryDraft } from "@/domain/library/document.ts";
import type { SongEntry } from "./song-csv.ts";

const newTag = "new-recorded-song";
const unknownPerformer = "performer-unadded";
const labelKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s·・—_\-/()（）「」『』,，.。]/gu, "");
const names = (text: string) => [
  ...new Set(
    text
      .split("、")
      .map((value) => value.trim())
      .filter(Boolean),
  ),
];
const groupCategory = (category: string | undefined, expected: string) =>
  category === expected ||
  (expected === "系列与组合" && category === "シリーズ");

export interface RecordingResult {
  readonly added: number;
  readonly pending: number;
}

export function entryTagSuggestions(
  snapshot: CatalogSnapshot,
  category: string,
) {
  return snapshot.tags
    .filter(
      (tag) =>
        tag.scope === "track" &&
        groupCategory(tag.category, category) &&
        tag.status !== "archived",
    )
    .map((tag) => tag.name)
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function recordSongs(
  snapshot: CatalogSnapshot,
  entries: readonly SongEntry[],
  id: () => string,
) {
  const document: LibraryDraft = {
    tags: [...snapshot.tags],
    tracks: [...snapshot.tracks],
    versions: [...snapshot.versions],
    videos: [...snapshot.videos],
  };
  function ensureTag(tag: Tag) {
    if (!document.tags.some((item) => item.id === tag.id))
      document.tags.push(tag);
    return tag.id;
  }
  function songTags(value: string, category: string) {
    return names(value).map(
      (name) =>
        document.tags.find(
          (tag) =>
            tag.scope === "track" &&
            groupCategory(tag.category, category) &&
            [tag.name, ...(tag.aliases ?? [])].some(
              (alias) => labelKey(alias) === labelKey(name),
            ),
        )?.id ??
        ensureTag({ id: "song-entry-" + id(), name, category, scope: "track" }),
    );
  }
  function performers(value: readonly string[]) {
    if (!value.length)
      return [
        ensureTag({
          id: unknownPerformer,
          name: "未添加",
          category: "performer",
          scope: "songVersion",
        }),
      ];
    return value.map(
      (name) =>
        document.tags.find(
          (tag) =>
            tag.scope === "songVersion" &&
            tag.id.startsWith("performer-") &&
            labelKey(tag.name) === labelKey(name),
        )?.id ??
        ensureTag({
          id: "performer-auto-" + id(),
          name,
          category: "performer",
          scope: "songVersion",
        }),
    );
  }

  let added = 0,
    pending = 0;
  for (const entry of entries) {
    const title = entry.title.trim();
    if (!title) continue;
    ensureTag({
      id: newTag,
      name: "新录入的歌曲",
      scope: "track",
      category: "收录状态",
    });
    const performerNames = names(entry.performer),
      trackId = "LOCAL-" + id();
    const track: EditingSong & { note: string } = {
      id: trackId,
      title,
      aliases: [],
      note: "",
      additionalIds: [],
      tagIds: [
        ...new Set([
          newTag,
          ...songTags(entry.project, "企划"),
          ...songTags(entry.group, "系列与组合"),
        ]),
      ],
    };
    const performerIds = performers(performerNames);
    append(document, track);
    if (track.importReview?.status === "pending") pending++;
    document.versions.push({
      id: "version-" + trackId,
      trackId,
      displayName: performerNames.join("、"),
      tagIds: [...new Set(performerIds)],
      note: "",
    });
    added++;
  }
  return {
    document: added ? document : snapshot,
    result: { added, pending } satisfies RecordingResult,
  };
}
