import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { EditingTag, LibraryDraft } from "./document.ts";

type Rename = { id: string; name: string };
export interface SongNames {
  title: string;
  performers: readonly Rename[];
  originals: readonly Rename[];
  syncRelated: boolean;
}

export function editableNames(data: LibraryDraft, id: string) {
  const track = data.tracks.find((item) => item.id === id);
  const versions = data.versions.filter((item) => item.trackId === id);
  const labels = new Map(data.tags.map((tag) => [tag.id, tag]));
  const defined = new Set(
    versions
      .flatMap((item) => item.tagIds)
      .filter(
        (tag) =>
          tag.startsWith("performer-") &&
          tag !== "performer-unadded" &&
          labels.has(tag),
      ),
  );
  return {
    title: track?.title ?? "",
    performers: [...defined].map((id) => ({
      id,
      name: labels.get(id)?.name ?? "",
    })),
    originals: versions
      .filter((item) => !item.tagIds.some((id) => defined.has(id)))
      .map((item) => ({ id: item.id, name: item.displayName })),
    syncRelated: false,
  };
}

export function renameSong(
  data: LibraryDraft,
  id: string,
  names: SongNames,
  createId: () => string,
) {
  const track = data.tracks.find((item) => item.id === id);
  const edits = names.performers.map(({ id, name }) => ({
    tag: data.tags.find((item) => item.id === id),
    name: name.trim(),
  }));
  if (
    !track ||
    !names.title.trim() ||
    edits.some((edit) => !edit.tag || !edit.name)
  )
    throw new Error("请填写歌名和歌手名称");
  track.title = names.title.trim();
  const rename = new Map(
    edits.flatMap((edit) =>
      edit.tag ? [[edit.tag.name, edit.name] as const] : [],
    ),
  );
  const renameIds = new Set(names.performers.map((item) => item.id));
  const versions = data.versions.filter((version) => version.trackId === id);
  for (const version of names.syncRelated ? data.versions : versions) {
    if (!version.tagIds.some((tag) => renameIds.has(tag))) continue;
    version.displayName =
      rename.get(version.displayName) ??
      version.displayName
        .split(/(、| × | · )/)
        .map((part) => rename.get(part) ?? part)
        .join("");
  }

  function performer(name: string, source?: EditingTag) {
    const found = data.tags.find(
      (tag) =>
        tag.id.startsWith("performer-") &&
        !tag.mergedInto &&
        tag.id !== "performer-unadded" &&
        tag.scope === (source?.scope ?? "songVersion") &&
        tag.name === name,
    );
    if (found) return found.id;
    const tag: EditingTag = {
      ...(source ?? { scope: "songVersion", category: "performer" }),
      id: "performer-local-" + createId(),
      name,
      aliases: [],
      userEdited: true,
    };
    data.tags.push(tag);
    return tag.id;
  }

  const replacements = new Map<string, string>();
  for (const { tag, name } of edits) {
    if (!tag || tag.name === name) continue;
    if (names.syncRelated) {
      tag.name = name;
      tag.userEdited = true;
    } else replacements.set(tag.id, performer(name, tag));
  }
  for (const version of versions) {
    version.tagIds = [
      ...new Set(version.tagIds.map((tag) => replacements.get(tag) ?? tag)),
    ];
  }
  for (const change of names.originals) {
    const version = versions.find((item) => item.id === change.id);
    if (!version) continue;
    const names = [
      ...new Set(
        change.name
          .split("、")
          .map((name) => name.trim())
          .filter(Boolean),
      ),
    ];
    version.displayName = names.join("、");
    const retained = version.tagIds.filter(
      (id) =>
        !id.startsWith("performer-") &&
        !["performer", "歌手/乐队"].includes(
          data.tags.find((tag) => tag.id === id)?.category ?? "",
        ),
    );
    if (
      !names.length &&
      !data.tags.some((tag) => tag.id === "performer-unadded")
    ) {
      data.tags.push({
        id: "performer-unadded",
        name: "未添加",
        scope: "songVersion",
        category: "performer",
      });
    }
    version.tagIds = [
      ...new Set([
        ...retained,
        ...(names.length
          ? names.map((name) => performer(name))
          : ["performer-unadded"]),
      ]),
    ];
  }
}

export function deletionFor(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const pickedTracks = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const pickedVideos = new Set(
    picks.filter((item) => item.kind === "video").map((item) => item.id),
  );
  const tracks = new Set(
    data.tracks
      .filter((track) => pickedTracks.has(track.id))
      .map((track) => track.id),
  );
  const versions = new Set(
    data.versions
      .filter((version) => tracks.has(version.trackId))
      .map((version) => version.id),
  );
  const videos = new Set(
    data.videos
      .filter(
        (video) =>
          versions.has(video.songVersionId) || pickedVideos.has(video.id),
      )
      .map((video) => video.id),
  );
  return { tracks, versions, videos };
}

export function deleteCatalogItems(
  data: LibraryDraft,
  groups: ReturnType<typeof deletionFor>,
) {
  data.tracks = data.tracks.filter((item) => !groups.tracks.has(item.id));
  data.versions = data.versions.filter((item) => !groups.versions.has(item.id));
  data.videos = data.videos.filter((item) => !groups.videos.has(item.id));
  return new Set([...groups.tracks, ...groups.versions, ...groups.videos]);
}
