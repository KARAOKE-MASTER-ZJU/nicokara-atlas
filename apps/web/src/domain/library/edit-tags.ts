import { addExclusiveVideoTag } from "@atlas/shared/rules/tag-rules";
import { placeTag, sidebarGroups } from "@/domain/catalog/facets.ts";
import type {
  SidebarScope,
  Song,
  SongVersion,
  Tag,
} from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { EditingTag, LibraryDraft } from "./document.ts";

const settingsId = "settings-sidebar-groups";
const baseVocal = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];
const canonicalIds = new Set([
  ...baseVocal,
  "unrecorded",
  "pending-review",
  "new-recorded-song",
  "pending-resource-search",
]);
const normalized = (name: string) =>
  name.normalize("NFKC").trim().toLowerCase();
const items = (data: LibraryDraft) => [
  ...data.tracks,
  ...data.versions,
  ...data.videos,
];
export const removable = (id: string) =>
  !id.startsWith("performer-") &&
  !id.startsWith("uploader-") &&
  id !== "unrecorded";

export function makeTag(data: LibraryDraft, name: string, id: string) {
  const next = name.trim();
  if (!next) throw new Error("请填写标签文字");
  if (
    data.tags.some(
      (tag) => !tag.mergedInto && normalized(tag.name) === normalized(next),
    )
  )
    throw new Error("该标签已经存在");
  const tag: EditingTag = { id, name: next, scope: "custom", userEdited: true };
  data.tags.push(tag);
  return tag;
}

export function groupsIn(data: LibraryDraft, scope: SidebarScope) {
  const deleted = data.tags.find(
    (item) => item.id === settingsId,
  )?.deletedGroups;
  return [
    ...new Set([
      ...sidebarGroups[scope].filter(
        (group) => !deleted?.[scope]?.includes(group),
      ),
      ...data.tags
        .filter((tag) => tag.id !== settingsId && !tag.mergedInto)
        .map((tag) => placeTag(tag, deleted))
        .filter((place) => place.scope === scope)
        .map((place) => place.group),
    ]),
  ];
}

export function groupMembers(
  data: LibraryDraft,
  scope: SidebarScope,
  name: string,
) {
  const deleted = data.tags.find(
    (item) => item.id === settingsId,
  )?.deletedGroups;
  return data.tags.filter((tag) => {
    if (tag.id === settingsId || tag.mergedInto) return false;
    const position = placeTag(tag, deleted);
    return position.scope === scope && position.group === name;
  });
}

function setGroup(tag: EditingTag, scope: SidebarScope, group: string) {
  tag.sidebarScope = scope;
  tag.sidebarGroup = tag.category = group;
  tag.userEdited = true;
}
function reviveGroup(data: LibraryDraft, scope: SidebarScope, group: string) {
  const settings = data.tags.find((item) => item.id === settingsId);
  if (!settings?.deletedGroups?.[scope]?.includes(group)) return;
  settings.deletedGroups = {
    ...settings.deletedGroups,
    [scope]: settings.deletedGroups[scope]?.filter((name) => name !== group),
  };
}

export function moveTag(
  data: LibraryDraft,
  id: string,
  scope: SidebarScope,
  group: string,
  before?: string,
) {
  const tag = data.tags.find((item) => item.id === id);
  if (!tag || tag.mergedInto || !group.trim() || id === before) return;
  reviveGroup(data, scope, group);
  const peers = groupMembers(data, scope, group)
    .filter((item) => item.id !== id)
    .sort(
      (a, b) =>
        (a.sidebarOrder ?? Infinity) - (b.sidebarOrder ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
  const position = peers.findIndex((item) => item.id === before);
  peers.splice(position < 0 ? peers.length : position, 0, tag);
  setGroup(tag, scope, group);
  peers.forEach((item, i) => {
    item.sidebarOrder = i;
  });
}

export function deleteTagGroup(
  data: LibraryDraft,
  scope: SidebarScope,
  group: string,
  destination: string,
) {
  const members = groupMembers(data, scope, group);
  if (members.length && (!destination.trim() || destination === group))
    throw new Error("请选择迁移标签的分组");
  for (const tag of members) setGroup(tag, scope, destination);
  let settings = data.tags.find((item) => item.id === settingsId);
  if (!settings) {
    settings = {
      id: settingsId,
      name: "标签分组设置",
      scope: "custom",
      userEdited: true,
    };
    data.tags.push(settings);
  }
  settings.deletedGroups = {
    ...settings.deletedGroups,
    [scope]: [...new Set([...(settings.deletedGroups?.[scope] ?? []), group])],
  };
}

export function editTag(
  data: LibraryDraft,
  id: string,
  name: string,
  group: string,
  aliases: readonly string[],
) {
  const source = data.tags.find((item) => item.id === id);
  if (!source || !name.trim() || !group.trim())
    throw new Error("请填写标签文字和分组");
  const existing = data.tags.find(
    (item) =>
      item.id !== id &&
      item.id !== settingsId &&
      !item.mergedInto &&
      normalized(item.name) === normalized(name),
  );
  if (existing) {
    existing.aliases = [
      ...new Set(
        [
          ...(existing.aliases ?? []),
          ...(source.aliases ?? []),
          ...aliases,
          source.name,
        ].filter(
          (alias) => alias && normalized(alias) !== normalized(existing.name),
        ),
      ),
    ];
    existing.userEdited = true;
    for (const item of items(data))
      item.tagIds = [
        ...new Set(item.tagIds.map((tag) => (tag === id ? existing.id : tag))),
      ];
    for (const tag of data.tags)
      if (tag.mergedInto === id) tag.mergedInto = existing.id;
    if (canonicalIds.has(id) || id.startsWith("uploader-")) {
      source.mergedInto = existing.id;
      source.userEdited = true;
    } else data.tags = data.tags.filter((item) => item.id !== id);
    return existing.id;
  }
  const position = placeTag(
    source,
    data.tags.find((item) => item.id === settingsId)?.deletedGroups,
  );
  source.name = name.trim();
  source.aliases = [...new Set(aliases)];
  if (position.group === group) setGroup(source, position.scope, group);
  else moveTag(data, id, position.scope, group);
}

export function relatedTagIds(
  track: Song | undefined,
  versions: readonly SongVersion[],
  tags: ReadonlyMap<string, Tag>,
) {
  return [
    ...new Set([
      ...(track?.tagIds ?? []),
      ...versions.flatMap((item) => item.tagIds),
    ]),
  ].filter((id) => {
    const scope = tags.get(id)?.scope;
    return (
      !id.startsWith("performer-") &&
      !id.startsWith("uploader-") &&
      !!scope &&
      scope !== "video"
    );
  });
}

function selectedItems(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const tracks = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const videos = new Set(
    picks.filter((item) => item.kind === "video").map((item) => item.id),
  );
  const versions = data.versions.filter((item) => tracks.has(item.trackId));
  const versionIds = new Set(versions.map((item) => item.id));
  return [
    ...data.tracks.filter((item) => tracks.has(item.id)),
    ...versions,
    ...data.videos.filter(
      (item) => videos.has(item.id) || versionIds.has(item.songVersionId),
    ),
  ];
}

export function batchTags(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const selected = new Set(
    selectedItems(data, picks).flatMap((item) => item.tagIds),
  );
  return data.tags
    .filter((tag) => removable(tag.id) && selected.has(tag.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function removeTags(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  ids: readonly string[],
) {
  const remove = new Set(ids.filter(removable));
  let changed = 0;
  for (const item of selectedItems(data, picks)) {
    const next = item.tagIds.filter((id) => !remove.has(id));
    if (item.tagIds.length !== next.length) {
      item.tagIds = next;
      changed++;
    }
  }
  return changed;
}

export function assignTag(
  data: LibraryDraft,
  target: CatalogPick,
  id: string,
  selection: readonly CatalogPick[] = [],
) {
  if (id.startsWith("performer-") || id.startsWith("uploader-")) return 0;
  const tag = data.tags.find((item) => item.id === id);
  if (!tag || tag.mergedInto) return 0;
  const tracks = new Set(
    selection.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const videos = new Set(
    selection.filter((item) => item.kind === "video").map((item) => item.id),
  );
  if (!tracks.size && target.kind === "track") tracks.add(target.id);
  const originals = data.versions.filter((version) =>
    tracks.has(version.trackId),
  );
  const originalIds = new Set(originals.map((version) => version.id));
  let targets: ReturnType<typeof items> = [];
  if (
    tag.scope === "video" ||
    (tag.scope === "custom" && target.kind === "video")
  ) {
    targets = data.videos.filter((video) =>
      videos.size
        ? videos.has(video.id)
        : target.kind === "video"
          ? video.id === target.id
          : originalIds.has(video.songVersionId),
    );
  } else if (target.kind === "track") {
    targets =
      tag.scope === "songVersion"
        ? originals
        : data.tracks.filter((item) => tracks.has(item.id));
  }
  let changed = 0;
  for (const item of targets) {
    if (
      id === "pending-review" &&
      !("reviewEligible" in item && item.reviewEligible)
    )
      continue;
    const labels = addExclusiveVideoTag(item.tagIds, id);
    if (
      labels.length !== item.tagIds.length ||
      labels.some((label, i) => label !== item.tagIds[i])
    ) {
      item.tagIds = labels;
      changed++;
    }
  }
  return changed;
}

export function prepareTags(data: LibraryDraft) {
  const trackTags = new Set(data.tracks.flatMap((track) => track.tagIds));
  const versionTags = new Set(
    data.versions.flatMap((version) => version.tagIds),
  );
  const resourceTags = new Set(data.videos.flatMap((video) => video.tagIds));
  data.tags = data.tags.filter(
    (tag) =>
      tag.id === settingsId ||
      tag.mergedInto ||
      baseVocal.includes(tag.id) ||
      trackTags.has(tag.id) ||
      versionTags.has(tag.id) ||
      resourceTags.has(tag.id),
  );
  for (const tag of data.tags) {
    if (tag.id === settingsId || tag.mergedInto) continue;
    const songs = trackTags.has(tag.id) || versionTags.has(tag.id);
    const resources = resourceTags.has(tag.id);
    if (!songs && !resources) continue;
    const type =
      songs && !resources
        ? "song"
        : resources && !songs
          ? "resource"
          : "shared";
    tag.sidebarScope ??= type;
    const scope: Tag["scope"] =
      type === "resource"
        ? "video"
        : type === "shared"
          ? "custom"
          : tag.id.startsWith("performer-") ||
              (!trackTags.has(tag.id) && versionTags.has(tag.id))
            ? "songVersion"
            : "track";
    tag.scope = scope;
  }
}
