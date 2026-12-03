import type {
  MetadataCatalog,
  MetadataSource,
} from "@/modules/metadata/catalog.js";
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
/**
 * 识别并剥离邦邦曲名中的游戏版本/技术后缀（如 [FULL]、[超高難易度SPECIAL]、(コラボver.) 等），仅作展示清洗或过滤判定，不改写原始来源标题
 * @param original 原始曲名
 * @returns 清洗后曲名、被剥离标签列表及结果是否为空的标记
 */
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
        // 方括号匹配游戏特殊谱面/原曲/FULL 标记，圆括号匹配联动/3D/英文/角色 ver. 标记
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

/**
 * 在入库或分组前整首排除带游戏特殊后缀标签的条目以及人工指定排除单曲，并级联裁剪关联版本、演唱者与复核项
 * @param catalog 待过滤的元数据目录
 * @returns 过滤后的目录副本与被排除曲目明细
 */
export function excludeTaggedBandoriTracks<T extends MetadataCatalog>(
  catalog: T,
) {
  const excluded: Exclusion[] = [];
  const names = new Map(catalog.performers.map((p) => [p.id, p.name]));
  // 排除标题带特殊后缀标签的曲目，以及人工指定的三首特殊排除曲（Mystic Light Quest、Stellar Stellar、合縁事変-ラプラス）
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
  // 按保留曲目同步收口 versions、performers 和 reviews，避免留下悬空引用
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

/**
 * 将原创目录按曲名、演唱者组合与有效版本后缀归组，生成用于 CSV/JSON 展示的汇总行与审计明细
 * @param catalog 过滤后的原创目录
 * @returns 汇总展示行 rows 与逐版本审计日志 audit
 */
export function cleanedOriginalRows(catalog: MetadataCatalog) {
  const actors = new Map(catalog.performers.map((p) => [p.id, p.name]));
  const rows = new Map<string, TitleGroup>();
  const audit = [];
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
      // 保留英文版/其他版本区分；仅重复已知乐队名的 ver. 后缀视为署名限定而不单独拆分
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
      const explicit = version?.vocalistIds || [];
      // 即使歌名与乐队相同，只要显式人声角色列表不同，仍视作独立演唱版本分列
      const differentVocalists =
        version &&
        row?.vocalistIds?.length &&
        explicit.length &&
        JSON.stringify([...row.vocalistIds].sort()) !==
          JSON.stringify([...explicit].sort());
      if (!row || differentVocalists) {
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
        rows.set(
          differentVocalists ? groupKey + ":" + version.id : groupKey,
          row,
        );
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
  // 优先以乐队/组合名作为展示署名，无组合名时回退至角色人声名单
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
