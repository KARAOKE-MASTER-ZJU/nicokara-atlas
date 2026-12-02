export interface SongEntry {
  readonly title: string;
  readonly performer: string;
  readonly project: string;
  readonly group: string;
}

export const songCsvTemplate = "\uFEFF歌名,歌手或组合,企划,组合\r\n";

export function parseSongCsv(raw: string): SongEntry[] {
  const text = raw.replace(/^\uFEFF/u, "");
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  function endCell() {
    row.push(cell.trim());
    cell = "";
  }
  function endRow() {
    endCell();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (char === "\r" || char === "\n")) {
      endRow();
      if (char === "\r" && text[i + 1] === "\n") i++;
    } else if (!quoted && char === ",") endCell();
    else cell += char;
  }
  if (quoted) throw new Error("CSV 中有未闭合的引号，请检查文件格式。");
  endRow();
  if (
    /^(?:歌名|歌曲|歌曲名|歌曲名称|歌曲标题|title)$/iu.test(rows[0]?.[0] ?? "")
  )
    rows.shift();
  return rows.flatMap(([title, performer = "", project = "", group = ""]) =>
    title ? [{ title, performer, project, group }] : [],
  );
}
