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
