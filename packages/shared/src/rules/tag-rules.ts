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

// 人声只认这几种写法（2026-12-06 与 StarFreedomX 商定，按旧曲库真实标题统计后精简）：
// Off：off vocal（含 offvocal、off_vocal）、vocal off、伴奏；On：on vocal、vocal on、原唱。
// 其他写法不猜，标「未标注Vocal」交给人声检测，免得误判
const OFF_PATTERNS = [
  /(?<![a-z])off[\s_-]*vocal(?![a-z])/,
  /(?<![a-z])vocal[\s_-]*off(?![a-z])/,
  /伴奏/,
];
const ON_PATTERNS = [
  /(?<![a-z])on[\s_-]*vocal(?![a-z])/,
  /(?<![a-z])vocal[\s_-]*on(?![a-z])/,
  /原唱/,
];

const matchesAny = (text: string, patterns: readonly RegExp[]) =>
  patterns.some((pattern) => pattern.test(text));
/** 只有一边命中才下判断；两边都命中（如「原唱/伴奏」）或都没命中就不判 */
const vocalEvidence = (text: string): string[] => {
  const off = matchesAny(text, OFF_PATTERNS);
  // 「无原唱」是 Off 的说法，不能当成原唱
  const on = matchesAny(text.replace(/[无無]原唱/g, " "), ON_PATTERNS);
  return off === on ? [] : [off ? "off" : "on"];
};
export function inferVideoTags(title: unknown, partTitle = "", _url = "") {
  const full = normalize(title);
  const part = normalize(partTitle);
  if (/\b(?:on|off)\s*(?:\/|&|and|\+)\s*(?:on|off)\b/.test(part)) return [];
  // 多 P 视频只看分 P 标题（总标题常把各分 P 的版本都列出来，回退去看会判错），单 P 看视频标题
  return vocalEvidence(removeAmbiguousVocalPhrases(partTitle ? part : full));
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
