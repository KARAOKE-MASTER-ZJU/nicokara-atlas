import { parse, type DefaultTreeAdapterTypes } from "parse5";
// 从萌娘百科提取的单条翻唱原唱署名记录
export interface OriginalCredit {
  sourceSongId?: string;
  sourceTitle: string;
  sourceCredit: string;
  sourceUrl: string;
}
// 萌娘百科原唱署名抓取结果集合
export interface OriginalCreditSource {
  records: OriginalCredit[];
  failures?: unknown[];
  collectedAt?: string;
}
import { HttpClient } from "@/modules/metadata/collection/http-client.js";

// 萌娘百科邦邦翻唱曲列表页与额外歌曲页地址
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

/**
 * 将含 colspan/rowspan 的 HTML 表格展开为规则二维单元格数组，避免合并单元格导致列错位
 * @param table 表格根节点
 * @returns 展开后的每行单元格列表
 */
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

/**
 * 解析萌娘百科「翻唱曲列表」页面中显式包含「ID / 歌曲名称 / 原唱」列的表格（绝不从专辑/演出「演唱」栏推测原唱）
 * @param html 页面 HTML 文本
 * @param url 来源页面 URL
 * @returns 提取出的原唱署名列表
 */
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

/**
 * 解析萌娘百科「额外歌曲」页面各 moe-infobox 信息框中的「曲名」与「原唱」，并定位最近的上级 h2 锚点
 * @param html 页面 HTML 文本
 * @param url 来源页面 URL
 * @returns 提取出的原唱署名列表
 */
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
    // 向上回溯前置兄弟节点找到所属的 h2 章节标题，拼出精确锚点链接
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

/**
 * 遵守 robots.txt 抓取萌娘百科邦邦翻唱列表与额外歌曲页，汇总显式原唱署名记录
 * @param directory HTTP 缓存目录
 * @param options 可注入的 HTTP 客户端与时钟函数（便于单测）
 * @returns 含署名记录、单页失败信息与采集时间的结果对象
 */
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
  // 先校验萌娘百科 robots.txt，未通过时直接记录失败返回
  try {
    await client.verifyPolicy("https://zh.moegirl.org.cn");
  } catch (error) {
    result.failures.push({
      source: "robots",
      message: (error as Error).message,
    });
    return result;
  }
  // 分别抓取并解析翻唱列表页与额外歌曲页，空结果视为版面或访问异常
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
