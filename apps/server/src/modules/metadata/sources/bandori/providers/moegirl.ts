import { parse, type DefaultTreeAdapterTypes } from "parse5";
export interface OriginalCredit {
  sourceSongId?: string;
  sourceTitle: string;
  sourceCredit: string;
  sourceUrl: string;
}
export interface OriginalCreditSource {
  records: OriginalCredit[];
  failures?: unknown[];
  collectedAt?: string;
}
import { HttpClient } from "@/modules/metadata/collection/http-client.js";

export const moegirlPages = {
  list: "https://zh.moegirl.org.cn/BanG_Dream!%E7%BF%BB%E5%94%B1%E6%9B%B2%E5%88%97%E8%A1%A8",
  extra:
    "https://zh.moegirl.org.cn/BanG_Dream!%E9%A2%9D%E5%A4%96%E6%AD%8C%E6%9B%B2",
};
type HtmlNode = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;
const tag = (node: HtmlNode) => ("tagName" in node ? node.tagName : undefined);
const attr = (node: HtmlNode | undefined, name: string) =>
  node && "attrs" in node
    ? node.attrs.find((a) => a.name === name)?.value
    : undefined;
const children = (
  node?: HtmlNode | null,
): DefaultTreeAdapterTypes.ChildNode[] => {
  if (!node) return [];
  if ("content" in node) return node.content.childNodes;
  return "childNodes" in node ? node.childNodes : [];
};
const walk = (node: HtmlNode): HtmlNode[] => [
  node,
  ...children(node).flatMap(walk),
];
function text(node: HtmlNode): string {
  if (["script", "style", "sup"].includes(tag(node) ?? "")) return "";
  if ("value" in node && node.nodeName === "#text") return node.value;
  return tag(node) === "br" ? " " : children(node).map(text).join("");
}
const clean = (node?: HtmlNode) =>
  node ? text(node).replace(/\s+/g, " ").trim() : "";
function nearest(node: HtmlNode, name: string): HtmlNode | null {
  const parent = "parentNode" in node ? node.parentNode : null;
  if (!parent || tag(parent) === name) return parent;
  return nearest(parent, name);
}

function rows(table: HtmlNode) {
  const spans = new Map<number, { cell: Element; left: number }>();
  return walk(table)
    .filter((n) => tag(n) === "tr" && nearest(n, "table") === table)
    .map((row) => {
      const result: Element[] = [];
      let col = 0;
      const inherit = () => {
        while (spans.has(col)) {
          const item = spans.get(col)!;
          result.push(item.cell);
          if (--item.left === 0) spans.delete(col);
          col++;
        }
      };
      for (const cell of children(row).filter(
        (n): n is Element => tag(n) === "th" || tag(n) === "td",
      )) {
        inherit();
        const width = Number(attr(cell, "colspan") || 1);
        const height = Number(attr(cell, "rowspan") || 1);
        if (
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width < 1 ||
          height < 1 ||
          width > 30 ||
          height > 30
        )
          throw Error("Invalid source table spans");
        for (let i = 0; i < width; i++) {
          result.push(cell);
          if (height > 1) spans.set(col, { cell, left: height - 1 });
          col++;
        }
      }
      inherit();
      return result;
    });
}

// Explicit 原唱 columns only. Album/live 演唱 fields never provide originals.
export function parseMoegirlList(html: string, url = moegirlPages.list) {
  const records = [];
  for (const table of walk(parse(html)).filter((n) => tag(n) === "table")) {
    const grid = rows(table);
    const headers = grid[0]?.map(clean) || [];
    if (!["ID", "歌曲名称", "原唱"].every((name) => headers.includes(name)))
      continue;
    const [id, title, credit] = ["ID", "歌曲名称", "原唱"].map((name) =>
      headers.indexOf(name),
    );
    for (const row of grid.slice(1)) {
      const sourceSongId = clean(row[id]).match(/^\d+/)?.[0];
      if (!sourceSongId || !row[title] || !row[credit]) continue;
      const sourceTitle = clean(row[title]);
      const sourceCredit = clean(row[credit]);
      if (sourceTitle && sourceCredit)
        records.push({
          sourceSongId,
          sourceTitle,
          sourceCredit,
          sourceUrl: url,
        });
    }
  }
  return records;
}

export function parseMoegirlExtra(html: string, url = moegirlPages.extra) {
  const records = [];
  for (const box of walk(parse(html)).filter((n) =>
    attr(n, "class")?.split(/\s+/).includes("moe-infobox"),
  )) {
    const fields = new Map<string, string>();
    for (const row of children(box).filter((n) => tag(n) === "div")) {
      const cells = children(row).filter((n) => tag(n) === "div");
      if (cells.length === 2) fields.set(clean(cells[0]), clean(cells[1]));
    }
    const sourceTitle = fields.get("曲名");
    const sourceCredit = fields.get("原唱");
    if (!sourceTitle || !sourceCredit) continue;
    let heading: HtmlNode | undefined = box;
    while (heading && !walk(heading).some((n) => tag(n) === "h2")) {
      const siblings = children(
        "parentNode" in heading ? heading.parentNode : null,
      );
      heading = siblings[siblings.findIndex((n) => n === heading) - 1];
    }
    const anchor =
      heading &&
      attr(
        walk(heading).find((n) => tag(n) === "h2"),
        "id",
      );
    records.push({
      sourceTitle,
      sourceCredit,
      sourceUrl: url + (anchor ? "#" + encodeURIComponent(anchor) : ""),
    });
  }
  return records;
}

export async function collectMoegirlBandori(
  directory: string,
  {
    client = new HttpClient(directory),
    now = () => new Date().toISOString(),
  }: {
    client?: {
      verifyPolicy(origin: string): Promise<unknown>;
      request(
        url: string,
        options: { json: false },
      ): Promise<{ data: string; collectedAt: string }>;
    };
    now?: () => string;
  } = {},
) {
  const result: {
    records: (OriginalCredit & { collectedAt: string })[];
    failures: { source: string; message: string }[];
    collectedAt: string;
  } = { records: [], failures: [], collectedAt: now() };
  try {
    await client.verifyPolicy("https://zh.moegirl.org.cn");
  } catch (error) {
    result.failures.push({
      source: "robots",
      message: (error as Error).message,
    });
    return result;
  }
  for (const [name, url] of Object.entries(moegirlPages)) {
    try {
      const response = await client.request(url, { json: false });
      const records = (name === "list" ? parseMoegirlList : parseMoegirlExtra)(
        response.data,
        url,
      );
      if (!records.length)
        throw Error(
          "No explicit original-credit fields; source layout or access changed",
        );
      result.records.push(
        ...records.map((record) => ({
          ...record,
          collectedAt: response.collectedAt,
        })),
      );
    } catch (error) {
      result.failures.push({ source: name, message: (error as Error).message });
    }
  }
  return result;
}
