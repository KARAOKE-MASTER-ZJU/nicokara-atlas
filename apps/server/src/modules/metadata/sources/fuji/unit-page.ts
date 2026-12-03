import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import type { FujiClient } from "./client.js";
import type { DirectoryRow } from "./types.js";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

function* elements(node: HtmlNode, tag: string): Generator<Element> {
  if ("tagName" in node && node.tagName === tag) yield node;
  if ("childNodes" in node) {
    for (const child of node.childNodes) yield* elements(child, tag);
  }
}

function textContent(node: HtmlNode): string {
  if ("value" in node) return node.value;
  return "childNodes" in node ? node.childNodes.map(textContent).join("") : "";
}

/**
 * 从歌曲详情 HTML 首个「ユニット」表行中提取指向 Fuji 组合页的 ID（空栏直接返回空数组，防止误读后续其他曲目的组合）
 * @param html 歌曲详情页 HTML 文本
 * @returns 提取到的组合数字 ID 列表
 */
export function pageUnitIds(html: string): string[] {
  for (const row of elements(parseFragment(html), "tr")) {
    const heading = row.childNodes.find(
      (cell) =>
        "tagName" in cell && (cell.tagName === "th" || cell.tagName === "td"),
    );
    if (!heading || textContent(heading).trim() !== "ユニット") continue;
    const ids: string[] = [];
    for (const link of elements(row, "a")) {
      const href = link.attrs.find((attr) => attr.name === "href")?.value ?? "";
      const match = /^https:\/\/fujiwarahaji\.me\/unit\/(\d+)\/?$/.exec(href);
      if (match) ids.push(match[1]);
    }
    return ids;
  }
  return [];
}

// 歌曲网页抓取与缓存命中统计
export interface PageStats {
  pageCalls: number;
  pageHits: number;
}

/**
 * 读取或按限流策略抓取歌曲详情网页 HTML（支持离线/TTL 缓存，触发 403 或人机校验时落盘 STOP.json 熔断）
 * @param client Fuji API 客户端
 * @param row 歌曲目录行
 * @param stats 网页请求与缓存统计对象
 * @returns 网页 HTML 文本；离线且无缓存时返回 null
 */
export async function readUnitPage(
  client: FujiClient,
  row: DirectoryRow,
  stats: PageStats,
) {
  const file = join(client.out, "raw", "page-music-" + row.song_id + ".html");
  const meta = join(client.out, "raw", "page-music-" + row.song_id + ".json");
  const stamp: { time: number } | null = await readFile(meta, "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => null);
  // 早期快照不含时间戳文件：在离线模式或尚未过期前继续复用已有原始页面
  if (client.offline || !stamp || Date.now() - stamp.time < client.ttl) {
    const cached = await readFile(file, "utf8").catch(() => null);
    if (cached) {
      stats.pageHits++;
      return cached;
    }
  }
  if (client.offline) return null;
  // 遵守请求限流后抓取页面，并检查是否触发反爬拦截
  await client.waitForRequestSlot();
  stats.pageCalls++;
  const response = await fetch(row.link, {
    headers: { "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)" },
    signal: AbortSignal.timeout(30000),
  });
  const html = await response.text();
  if (
    response.status === 403 ||
    /captcha|cf-chl-|verify you are human/i.test(html)
  ) {
    await atomicJson(join(client.out, "STOP.json"), {
      url: row.link,
      status: response.status,
      reason: "challenge_or_403",
    });
    client.blocked = true;
    throw Error("challenge_or_403");
  }
  if (!response.ok) throw Error("Page HTTP " + response.status);
  await writeFile(file, html);
  await atomicJson(meta, { url: row.link, time: Date.now() });
  return html;
}
