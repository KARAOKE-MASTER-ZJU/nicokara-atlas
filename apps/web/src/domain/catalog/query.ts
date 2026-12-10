export type SearchFieldName = "up" | "cat" | "artist";

export interface SearchToken {
  start: number;
  end: number;
  field: SearchFieldName | null;
  excluded: boolean;
  quoted: boolean;
  value: string;
}

// 先读原文再规范化值，避免把全角冒号或全角英文字母认成语法。
const fieldPrefix = /^(-?)(up|cat|artist):/i;
const space = /\s/u;
const quotedEscape = /^\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/;

/** 保留每个词在输入框中的位置。引号内允许空格；未闭合的引号读到输入末尾。 */
export function parseSearchQuery(query: string): SearchToken[] {
  const tokens: SearchToken[] = [];
  let offset = 0;
  while (offset < query.length) {
    if (space.test(query[offset]!)) {
      offset++;
      continue;
    }
    const start = offset;
    const prefix = fieldPrefix.exec(query.slice(start));
    offset += prefix?.[0].length ?? 0;
    const quoted = query[offset] === '"';
    if (quoted) offset++;
    let value = "";
    let inQuote = quoted;
    while (offset < query.length) {
      const char = query[offset]!;
      if (!inQuote && space.test(char)) break;
      offset++;
      if (inQuote && char === '"') {
        inQuote = false;
        continue;
      }
      if (inQuote && char === "\\") {
        const escaped = quotedEscape.exec(query.slice(offset - 1));
        if (escaped) {
          value += JSON.parse('"' + escaped[0] + '"') as string;
          offset += escaped[0].length - 1;
          continue;
        }
      }
      value += char;
    }
    tokens.push({
      start,
      end: offset,
      field: prefix ? (prefix[2]!.toLowerCase() as SearchFieldName) : null,
      excluded: prefix?.[1] === "-",
      quoted,
      value,
    });
  }
  return tokens;
}

export function formatSearchFilter(
  field: SearchFieldName,
  value: string,
  excluded: boolean,
) {
  const formatted = /[\s"\\]/u.test(value) ? JSON.stringify(value) : value;
  return (excluded ? "-" : "") + field + ":" + formatted;
}

/** 只替换光标所在的词。右侧已有分隔空白时沿用它，光标移到分隔符之后。 */
export function replaceSearchToken(
  query: string,
  token: SearchToken,
  syntax: string,
) {
  const prefix = query.slice(0, token.start) + syntax;
  const suffix = query.slice(token.end);
  return {
    value: prefix + (space.test(suffix[0] ?? "") ? "" : " ") + suffix,
    caret: prefix.length + 1,
  };
}
