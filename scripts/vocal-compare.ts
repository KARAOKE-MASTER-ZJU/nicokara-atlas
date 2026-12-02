import fs from "node:fs";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { LibraryData } from "../apps/server/src/domains/library/model.ts";
const backup: LibraryData = JSON.parse(
  fs.readFileSync(process.argv[2], "utf8"),
).library;
const live: LibraryData = JSON.parse(
  fs.readFileSync(process.argv[3], "utf8"),
).data;
const norm = (s: string) =>
  String(s || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
const titles = new Set(
  backup.tracks.flatMap((t) => [t.title, ...(t.aliases || [])]).map(norm),
);
const tracks = new Set(
  live.tracks
    .filter((t) =>
      [t.title, ...(t.aliases || [])].some((s) => titles.has(norm(s))),
    )
    .map((t) => t.id),
);
const versions = new Set(
  live.versions.filter((v) => tracks.has(v.trackId)).map((v) => v.id),
);
const refs = new Map<string, Set<string>>();
for (const v of backup.videos) {
  const key = resourceIdentity(v.url),
    tags = v.tagIds.filter((t) => t === "on" || t === "off");
  if (!refs.has(key)) refs.set(key, new Set());
  for (const t of tags) refs.get(key)!.add(t);
}
const rows = live.videos
  .filter((v) => versions.has(v.songVersionId))
  .map((v) => {
    const split = v.title.lastIndexOf(" / ");
    return {
      id: v.id,
      url: v.url,
      title: v.title,
      current: v.tagIds.filter((t) => t === "on" || t === "off"),
      backup: [...(refs.get(resourceIdentity(v.url)) || [])],
      inferred: inferVideoTags(
        v.sourceTitle ?? (split < 0 ? v.title : v.title.slice(0, split)),
        v.sourcePartTitle ?? (split < 0 ? "" : v.title.slice(split + 3)),
      ),
    };
  });
fs.writeFileSync(
  "outputs/vocal-comparison.json",
  JSON.stringify({ matchedSongs: tracks.size, rows }, null, 2),
);
console.log({
  matchedSongs: tracks.size,
  resources: rows.length,
  tagged: rows.filter((r) => r.current.length).length,
  backupMatched: rows.filter((r) => r.backup.length).length,
  missingReference: rows.filter(
    (r) => !r.current.length && r.backup.length === 1,
  ).length,
});
console.log(
  "Missed rules",
  rows
    .filter((r) => r.backup.length === 1 && r.inferred[0] !== r.backup[0])
    .slice(0, 65),
);
