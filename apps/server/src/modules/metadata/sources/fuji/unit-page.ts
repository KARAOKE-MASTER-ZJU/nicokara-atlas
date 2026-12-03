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
    // An empty unit row is authoritative; later tables can describe related songs.
    return ids;
  }
  return [];
}

export interface PageStats {
  pageCalls: number;
  pageHits: number;
}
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
  // Early snapshots have no timestamp. The raw page remains useful in offline
  // mode and until an online run actually replaces it.
  if (client.offline || !stamp || Date.now() - stamp.time < client.ttl) {
    const cached = await readFile(file, "utf8").catch(() => null);
    if (cached) {
      stats.pageHits++;
      return cached;
    }
  }
  if (client.offline) return null;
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
