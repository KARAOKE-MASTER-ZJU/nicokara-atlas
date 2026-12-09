export function foldText(value: string) {
  // 对应的平假名码位比片假名小 0x60。先拆开浊音，「ヷ」也能和「わ゙」匹配。
  return value
    .normalize("NFKD")
    .replace(/[ァ-ヶヽ]/gu, (kana) =>
      String.fromCharCode(kana.charCodeAt(0) - 0x60),
    )
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s·・—_\-/()（）「」『』,，.。]/g, "");
}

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
