import type { ArtistDictionary, SourceSong } from "./llfans/types.js";
import type { CleanVersion } from "./llfans-clean.js";
import { cleanSongs, toCatalog } from "./llfans-clean.js";
import {
  splitLlFansSingers,
  llFansSingerKey,
} from "../domains/metadata/rules/llfans-singers.js";
import { excludedLlSongs } from "../domains/metadata/rules/llfans-policy.js";
export function selectLlFans(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  collectedAt: string,
) {
  const { candidates, missing } = cleanSongs(songs, dictionary);
  const selected = [],
    reviews = [];
  for (const song of candidates.sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  )) {
    if (excludedLlSongs.has(String(song.song_id))) continue;
    const versions = song.versions.filter(
      (
        v,
      ): v is CleanVersion & {
        performer: NonNullable<CleanVersion["performer"]>;
      } => Boolean(!v.instrumental && v.performer?.name),
    );
    versions.sort((a, b) =>
      BigInt(a.version_id) < BigInt(b.version_id)
        ? -1
        : BigInt(a.version_id) > BigInt(b.version_id)
          ? 1
          : 0,
    );
    if (!versions.length) {
      reviews.push({
        song_id: song.song_id,
        title: song.title,
        reasons: ["no_named_vocal_version"],
      });
      continue;
    }
    selected.push({
      ...versions[0],
      selection_basis: {
        rule: "user_requested_smallest_version_id",
        description:
          "按用户指定，选具名非伴奏原唱中最小版本ID对应的演唱者作为原唱；未核验cover",
      },
    });
  }
  const catalog = toCatalog(selected, reviews, collectedAt);
  // User's original-singer convention does not assert factual composition/cover status.
  for (const t of catalog.tracks) {
    t.songType = null;
    t.sourceType = "user_requested_smallest_version_id";
  }
  const performers = new Map(catalog.performers.map((p) => [p.id, p]));
  for (const v of catalog.versions) {
    v.songType = null;
    v.performerIds = v.performerIds.flatMap((id) => {
      const raw = performers.get(id)!,
        names = splitLlFansSingers(raw.name);
      if (names.length === 1) return [id];
      return names.map((name) => {
        const id = `llfans:credit:${llFansSingerKey(name)}`;
        if (!performers.has(id))
          performers.set(id, {
            ...raw,
            id,
            name,
            kind: null,
            creditFrom: raw.id,
          });
        return id;
      });
    });
  }
  const used = new Set(
    catalog.versions.flatMap((v) => [...v.performerIds, ...v.vocalistIds]),
  );
  catalog.performers = [...performers.values()].filter((p) => used.has(p.id));
  return {
    selected,
    catalog,
    reviews,
    missing,
    excluded: candidates
      .filter((song) => excludedLlSongs.has(String(song.song_id)))
      .map((song) => ({
        song_id: song.song_id,
        title: song.title,
        reason: excludedLlSongs.get(String(song.song_id)),
      })),
  };
}
