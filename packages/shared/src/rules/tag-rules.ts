interface ScreenableVideo {
  url?: string;
  title?: string;
  tagIds?: string[];
  sourcePartTitle?: string;
  duration?: unknown;
  durationScreened?: boolean;
}

const normalize = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .toLowerCase();
const removeAmbiguousVocalPhrases = (value: string) =>
  value
    .replace(
      /\b(?:on|off)\s*(?:\/|&|and|\+)\s*(?:on|off)(?:\s*[-_ ]?vocal)?\b/gi,
      " ",
    )
    .replace(/\bon\s*(?:\/|&|and|\+)\s*off\s*[-_ ]?vocal\b/gi, " ")
    .replace(/\boff\s*(?:\/|&|and|\+)\s*on\s*[-_ ]?vocal\b/gi, " ")
    .replace(/オン\s*[／/&＆]\s*オフ(?:ボーカル|ボ)?/g, " ");

const OFF_PATTERNS = [
  /(?:^|[^a-z0-9])off[\s_-]*vocal\b/,
  /\bvocal[\s_-]*off\b/,
  /\boff[\s_-]*v\b/,
  /^\s*off\s*$/,
  /[[({【]\s*off\s*[\])}】]/,
  /消音|消人声|消人聲|无主唱|無主唱/,
  /(?:^|[^a-z])(?:inst|instrumental)(?=$|[^a-z])/,
  /(?:^|[\s[({【])(?:和声|和聲|ハモリ|chorus)(?:$|[\s\])}】])/,
  /\boff\s*[-_ ]?vocal\b/,
  /\boffvocal\b/,
  /\boff\s*ver(?:sion)?\b/,
  /オフボ(?:ーカル)?/,
  /ボーカルなし/,
  /歌なし/,
  /声なし/,
  /无人声|無人声|无原唱|無原唱|去人声|去人聲/,
  /(?:纯|純)?伴奏/,
  /和声伴奏|和聲伴奏/,
  /无和声|無和聲/,
  /\binstrumental\b/,
  /\binst(?:\.|\s|$)/,
  /カラオケ音源/,
  /(?:dam|wzy)\s*音源/,
];
const ON_PATTERNS = [
  /(?:^|[^a-z0-9])on[\s_-]*vocal\b/,
  /\bvocal[\s_-]*on\b/,
  /\bon[\s_-]*v\b/,
  /^\s*on\s*$/,
  /[[({【]\s*on\s*[\])}】]/,
  /人声版|人聲版|带原唱|帶原唱/,
  /\bon\s*[-_ ]?vocal\b/,
  /\bonvocal\b/,
  /\bon\s*ver(?:sion)?\b/,
  /オンボ(?:ーカル)?/,
  /ボーカルあり/,
  /歌あり/,
  /有人声|有人聲|带人声|帶人聲|原唱|原声|原聲|原曲/,
];

const matchesAny = (text: string, patterns: readonly RegExp[]) =>
  patterns.some((pattern) => pattern.test(text));
const vocalEvidence = (text: string): string[] => {
  const off = matchesAny(text, OFF_PATTERNS);
  const on = matchesAny(
    text.replace(/无原唱|無原唱|无人声|無人声|無人聲|无和声|無和聲/g, " "),
    ON_PATTERNS,
  );
  return off === on ? [] : [off ? "off" : "on"];
};
const withoutSongNames = (text: string, names: readonly string[]) => {
  for (const normalized of [
    ...new Set(names.filter(Boolean).map((name) => normalize(name).trim())),
  ].sort((a, b) => b.length - a.length)) {
    if (normalized) text = text.replace(normalized, " ");
  }
  return text;
};
const sourceEvidence = (text: string): string[] => {
  // Chorus here describes an audio variant, with song names removed by the caller.
  if (/(?:^|[^a-z0-9])chorus(?=$|[^a-z0-9])|保留和[声聲]/.test(text))
    return ["off"];
  const explicit = vocalEvidence(text);
  if (explicit.length) return explicit;
  if (/(?:^|[^a-z0-9])(?:cd|live)\s*(?:音[频頻]|音源)/.test(text))
    return ["on"];
  return [];
};

export function inferVideoTags(
  title: unknown,
  partTitle = "",
  _url = "",
  songNames: readonly string[] = [],
) {
  const full = withoutSongNames(normalize(title), songNames);
  const part = withoutSongNames(normalize(partTitle), songNames);
  if (/\b(?:on|off)\s*(?:\/|&|and|\+)\s*(?:on|off)\b/.test(part)) return [];
  const partEvidence = sourceEvidence(removeAmbiguousVocalPhrases(part));
  if (partEvidence.length) return partEvidence;
  // A list of distinct audio sources in an overall title is not a page label.
  const listedTypes = new Set(
    [
      ...full.matchAll(
        /\b(?:cd|live|chorus)\b|\b(?:on|off)[\s_-]*vocal\b|伴奏/g,
      ),
    ].map((match) => match[0]),
  );
  const mixedFull =
    (listedTypes.size > 1 && /[/&、+]/.test(full)) ||
    /\b(?:on|off)\s*(?:\/|&|and|\+)\s*(?:on|off)\b/.test(full);
  const fullEvidence = mixedFull
    ? []
    : sourceEvidence(removeAmbiguousVocalPhrases(full));
  if (fullEvidence.length) return fullEvidence;
  return [];
}

export function inferVideoTagsV1(title: unknown, partTitle = "") {
  const full = normalize(title);
  const part = normalize(partTitle);
  const vocalSource = removeAmbiguousVocalPhrases(part || full);
  const tags = [];
  const off = matchesAny(vocalSource, OFF_PATTERNS);
  const on = matchesAny(vocalSource, ON_PATTERNS);
  if (off !== on) tags.push(off ? "off" : "on");
  return tags;
}

export function inferSiblingVocalTags(videos: readonly ScreenableVideo[]) {
  const groups = new Map<string, Map<number, ScreenableVideo[]>>();
  for (const video of videos) {
    const bvid = String(video.url || "").match(/BV[a-z0-9]+/i)?.[0];
    if (!bvid) continue;
    const page = Number(String(video.url).match(/[?&]p=(\d+)/)?.[1] || 1);
    if (!groups.has(bvid)) groups.set(bvid, new Map());
    const pages = groups.get(bvid)!;
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page)!.push(video);
  }
  let changed = 0;
  for (const pages of groups.values()) {
    if (pages.size < 2) continue;
    const offPages = [...pages.values()].filter((entries) =>
      entries.some((video) => (video.tagIds || []).includes("off")),
    );
    if (offPages.length === 0) continue;
    for (const entries of pages.values()) {
      // The same BV+P can be assigned to multiple songs; do not infer On on
      // an existing Off page simply because another copy has no tag.
      if (entries.some((video) => (video.tagIds || []).includes("off")))
        continue;
      for (const video of entries) {
        if ((video.tagIds || []).some((tag) => tag === "on" || tag === "off"))
          continue;
        const part = normalize(
          video.sourcePartTitle ??
            String(video.title || "")
              .split(" / ")
              .at(-1),
        );
        if (
          !/^(?:假名|罗马音|羅馬音|字幕|仅封面|封面|修正版|补全漏音)(?:$|[\s（(【[])/.test(
            part,
          )
        )
          continue;
        video.tagIds = [...(video.tagIds || []), "on"];
        changed++;
      }
    }
  }
  return changed;
}

export function addExclusiveVideoTag(
  tagIds: readonly string[] = [],
  id: string,
) {
  const vocalIds = [
    "on",
    "off",
    "vocal-unmarked",
    "vocal-pending-confirmation",
  ];
  return [
    ...new Set([
      ...tagIds.filter(
        (tag) => !vocalIds.includes(id) || !vocalIds.includes(tag),
      ),
      id,
    ]),
  ];
}

export function durationSeconds(value: unknown) {
  if (typeof value === "number")
    return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value ?? "")
    .normalize("NFKC")
    .trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (!/^\d+:\d{1,2}(?::\d{1,2})?$/.test(text)) return null;
  const parts = text.split(":").map(Number);
  if (parts.slice(1).some((part) => part >= 60)) return null;
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

export function screenVideoDurations(videos: readonly ScreenableVideo[]) {
  let added = 0;
  for (const video of videos) {
    if (video.durationScreened) continue;
    const seconds = durationSeconds(video.duration);
    if (seconds === null) continue;
    if (
      (seconds < 20 || seconds > 600) &&
      !(video.tagIds || []).includes("custom-time-anomaly")
    ) {
      video.tagIds = [...(video.tagIds || []), "custom-time-anomaly"];
      added++;
    }
    video.durationScreened = true;
  }
  return added;
}
