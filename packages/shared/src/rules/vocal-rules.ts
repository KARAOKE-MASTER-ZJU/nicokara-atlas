import type { Vocal } from "./catalog.js";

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
// 另外，分 P 标题去掉空白和括号后整个就是 off / on 的，判为 Off / On（2026-12-18 加）；
// 整个就是 inst / vocal 的，同样判为 Off / On（2026-12-20 加）。
// 以上都没写时，有和声、Karaoke ver、カラオケ ver 的判为 Off（2026-12-24 加）；
// 同时写了 On 和 Off 的仍然不判。
// 其他写法不猜，记为 unknown 交给人声检测，免得误判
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
// 只在标题没写 On / Off 时才看：「和声 on vocal」是 On
const FALLBACK_OFF_PATTERNS = [
  /和[声聲]/,
  /(?:(?<![a-z])karaoke|カラオケ)[\s_.-]*ver(?:sion)?(?![a-z])/,
];

// 分 P 标题只有一个 on / off / inst / vocal 时没有别的意思；
// 带其他字的（Stage off、on the way、inst ver.）不判
const BARE_WORDS: Readonly<Record<string, Vocal>> = {
  off: "off",
  inst: "off",
  on: "on",
  vocal: "on",
};
const bareSwitch = (part: string): Vocal | null => {
  const word = part.replace(/[\s()[\]{}<>【】「」『』〈〉《》〔〕]/g, "");
  return Object.hasOwn(BARE_WORDS, word) ? BARE_WORDS[word]! : null;
};

const matchesAny = (text: string, patterns: readonly RegExp[]) =>
  patterns.some((pattern) => pattern.test(text));

/** 只有一边命中才下判断；两边都命中（如「原唱/伴奏」）就不判，都没命中再看次级写法 */
const vocalEvidence = (title: string): Vocal => {
  const text = removeAmbiguousVocalPhrases(title);
  const off = matchesAny(text, OFF_PATTERNS);
  // 「无原唱」是 Off 的说法，不能当成原唱
  const on = matchesAny(text.replace(/[无無]原唱/g, " "), ON_PATTERNS);
  if (off !== on) return off ? "off" : "on";
  // 去掉过「on/off vocal」这类写法的，也算同时写了 On 和 Off
  const unmarked = !off && text === title;
  return unmarked && matchesAny(text, FALLBACK_OFF_PATTERNS)
    ? "off"
    : "unknown";
};

/** 按标题判断人声：on / off，判断不了是 unknown（交给人声检测或人） */
export function inferVocal(title: unknown, partTitle = ""): Vocal {
  const full = normalize(title);
  const part = normalize(partTitle);
  if (/\b(?:on|off)\s*(?:\/|&|and|\+)\s*(?:on|off)\b/.test(part))
    return "unknown";
  const bare = partTitle ? bareSwitch(part) : null;
  if (bare) return bare;
  // 多 P 视频只看分 P 标题（总标题常把各分 P 的版本都列出来，回退去看会判错），单 P 看视频标题
  return vocalEvidence(partTitle ? part : full);
}
