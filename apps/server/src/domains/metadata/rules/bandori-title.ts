import type { MetadataCatalog, MetadataSource } from "../catalog.js";
interface TitleGroup {
  project: string;
  title: string;
  singers: (string | undefined)[] | null;
  creditIds: string[];
  variants: string[];
  trackIds: string[];
  versionIds: string[];
  originalTitles: string[];
  sources: MetadataSource[];
  vocalistIds?: string[];
  singerDisplay?: string | null;
}
interface Exclusion {
  trackId: string;
  original: string;
  labels: string[];
  singerDisplay: string | null;
  sources: MetadataSource[];
  versionIds: string[];
}
// A display transformation only: source titles, IDs and version evidence remain intact.
export function cleanBandoriTitle(original: string) {
  const removed: { label: string; text: string; kind: string }[] = [];
  const clean = original
    .replace(
      /[[［]([^\]］]*)[\]］]|[（(]([^()（）]*)[)）]/gu,
      (
        label: string,
        square: string | undefined,
        round: string | undefined,
      ) => {
        const text = (square ?? round)!.normalize("NFKC").trim();
        const compact = text.replace(/\s+/g, "");
        const squareTag =
          square !== undefined &&
          (/^(?:原曲|FULL)$/i.test(compact) ||
            /^超高難易度(?:新)?SPECIAL$/i.test(compact) ||
            /^期間限定SPECIAL$/i.test(compact));
        const roundTag =
          round !== undefined &&
          (/^(?:コラボver\.?|3Dライブモード対応|English\s+Version)$/i.test(
            text,
          ) ||
            /^.+?\s*ver\.?$/i.test(text));
        if (squareTag || roundTag) {
          removed.push({
            label,
            text,
            kind:
              squareTag || compact === "3Dライブモード対応"
                ? "technical"
                : "version",
          });
          return "";
        }
        return label;
      },
    )
    .trim()
    .replace(/ {2,}/g, " ");
  return { original, title: clean || original, removed, emptyResult: !clean };
}

// Exclude entire source tracks before display grouping or database import.
export function excludeTaggedBandoriTracks<T extends MetadataCatalog>(
  catalog: T,
) {
  const excluded: Exclusion[] = [],
    names = new Map(catalog.performers.map((p) => [p.id, p.name]));
  const tracks = catalog.tracks.filter((track) => {
    const versions = catalog.versions.filter((v) => v.trackId === track.id);
    const labels = cleanBandoriTitle(track.title).removed.map((t) => t.label);
    if (track.title.normalize("NFKC").trim() === "Mystic Light Quest")
      labels.push("单独排除：Mystic Light Quest");
    if (track.title.normalize("NFKC").trim() === "Stellar Stellar")
      labels.push("单独排除：Stellar Stellar（仅保留已有原唱）");
    if (
      track.title.normalize("NFKC").trim() === "合縁事変" &&
      versions.some((v) =>
        [...v.performerIds, ...(v.vocalistIds || [])].some(
          (id) =>
            names.get(id)?.normalize("NFKC").trim() === "ラプラス・ダークネス",
        ),
      )
    )
      labels.push("单独排除：合縁事変 - ラプラス・ダークネス");
    if (!labels.length) return true;
    excluded.push({
      trackId: track.id,
      original: track.title,
      labels,
      singerDisplay: versions.length
        ? versions
            .map((v) => v.performerIds.map((id) => names.get(id)).join("、"))
            .join(" / ")
        : null,
      sources: track.sources || [track.source],
      versionIds: versions.map((v) => v.id),
    });
    return false;
  });
  const ids = new Set(tracks.map((t) => t.id));
  const versions = catalog.versions.filter((v) => ids.has(v.trackId));
  const actors = new Set(
    versions.flatMap((v) => [...v.performerIds, ...(v.vocalistIds || [])]),
  );
  return {
    catalog: {
      ...catalog,
      tracks,
      versions,
      performers: catalog.performers.filter((p) => actors.has(p.id)),
      reviews: catalog.reviews.filter(
        (r) =>
          ids.has(r.evidence?.trackId as string) ||
          (r.evidence?.trackIds as string[] | undefined)?.every((id) =>
            ids.has(id),
          ),
      ),
    },
    excluded,
  };
}

export function cleanedOriginalRows(catalog: MetadataCatalog) {
  const actors = new Map(catalog.performers.map((p) => [p.id, p.name])),
    rows = new Map<string, TitleGroup>(),
    audit = [];
  for (const track of catalog.tracks) {
    const result = { ...cleanBandoriTitle(track.title), title: track.title };
    const versions = catalog.versions.filter((v) => v.trackId === track.id);
    for (const version of versions.length ? versions : [null]) {
      const creditIds = version
        ? [
            ...new Set([
              ...version.performerIds,
              ...(version.vocalistIds || []),
            ]),
          ]
        : [];
      const singers = creditIds.map((id) => actors.get(id));
      const performerNames = version
        ? version.performerIds.map((id) => actors.get(id))
        : [];
      // English/parallel/alternate recordings still retain their version distinction.
      // A suffix repeating the already-known group is simply a credit qualification.
      const variants = result.removed
        .filter(
          (t) =>
            t.kind === "version" &&
            !performerNames.some(
              (name) => t.text.replace(/\s*ver\.?$/i, "").trim() === name,
            ),
        )
        .map((t) => t.text.normalize("NFKC").toLowerCase())
        .sort();
      const groupKey = JSON.stringify([
        result.title,
        version?.performerIds?.slice().sort() || [`unknown:${track.id}`],
        variants,
      ]);
      let row = rows.get(groupKey);
      if (!row) {
        row = {
          project: "BanG Dream!",
          title: result.title,
          singers: creditIds.length ? singers : null,
          creditIds,
          variants,
          trackIds: [],
          versionIds: [],
          originalTitles: [],
          sources: [],
        };
        rows.set(groupKey, row);
      }
      // Never manufacture a joint vocal credit from differing explicit singer lists.
      const explicit = version?.vocalistIds || [];
      if (
        row.vocalistIds?.length &&
        explicit.length &&
        JSON.stringify([...row.vocalistIds].sort()) !==
          JSON.stringify([...explicit].sort())
      ) {
        row = {
          project: "BanG Dream!",
          title: result.title,
          singers: creditIds.length ? singers : null,
          creditIds,
          variants,
          trackIds: [],
          versionIds: [],
          originalTitles: [],
          sources: [],
        };
        rows.set(`${groupKey}:${version!.id}`, row);
      }
      row.vocalistIds = explicit.length ? explicit : row.vocalistIds || [];
      row.creditIds = [...new Set([...row.creditIds, ...creditIds])];
      row.singers = row.creditIds.length
        ? row.creditIds.map((id) => actors.get(id))
        : null;
      row.trackIds.push(track.id);
      if (version) row.versionIds.push(version.id);
      row.originalTitles.push(track.title);
      for (const s of track.sources || [track.source])
        if (!row.sources.some((p) => p.id === s.id)) row.sources.push(s);
      audit.push({
        title: result.title,
        original: track.title,
        singers: creditIds.length ? singers : null,
        removed: result.removed.map((t) => t.label),
        trackId: track.id,
        versionId: version?.id || null,
        sources: track.sources || [track.source],
      });
    }
  }
  for (const row of rows.values()) {
    const people = new Set(row.vocalistIds || []);
    const groups = row.creditIds
      .filter((id) => !people.has(id))
      .map((id) => actors.get(id));
    const vocals = [...people].map((id) => actors.get(id));
    row.singerDisplay = groups.length
      ? groups.join("、")
      : vocals.join("、") || null;
  }
  return { rows: [...rows.values()], audit };
}
