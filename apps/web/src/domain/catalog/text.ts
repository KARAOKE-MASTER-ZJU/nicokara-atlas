export function foldPhrase(value: string) {
  // 对应的平假名码位比片假名小 0x60。先拆开浊音，「ヷ」也能和「わ゙」匹配。
  return value
    .normalize("NFKD")
    .replace(/[ァ-ヶヽ]/gu, (kana) =>
      String.fromCharCode(kana.charCodeAt(0) - 0x60),
    )
    .normalize("NFC")
    .toLowerCase();
}

export const compactText = (folded: string) =>
  folded.replace(/[\s·・—_\-/()（）「」『』,，.。]/g, "");

export const foldText = (value: string) => compactText(foldPhrase(value));

// 精确筛选保留名字里的标点、空格和假名，并沿用分类名的 NFKC 判重规则。
export const exactName = (value: string) =>
  value.normalize("NFKC").trim().toLowerCase();

// 与服务端 artist_name_key 一致：NFKC 归一化、去掉所有空白、转小写。
export const artistNameKey = (value: string) =>
  value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

// 演唱者筛选与候选匹配：保留标点和分隔符，忽略大小写、假名、全半角与空白。
export const foldArtist = (value: string) =>
  foldPhrase(value).replace(/\s+/gu, "");

export function searchTerms(value: string) {
  return value
    .normalize("NFKC")
    .trim()
    .split(/\s+/u)
    .map(foldText)
    .filter(Boolean);
}

export function matchesTerms(
  normalizedFields: readonly string[],
  terms: readonly string[],
) {
  return terms.every((term) =>
    normalizedFields.some((field) => field.includes(term)),
  );
}
