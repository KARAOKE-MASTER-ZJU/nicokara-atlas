export function foldText(value: string) {
  return value
    .normalize("NFKC")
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
