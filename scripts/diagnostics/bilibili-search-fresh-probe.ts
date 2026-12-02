import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Standalone live probe: no project imports, stored results, or login cookies.
const out = path.resolve(process.argv[2] || "outputs/bilibili-fresh-probe");
fs.mkdirSync(out, { recursive: true });
const cases = [
  { keyword: "Yes! BanG_Dream! - Poppin'Party", target: "BV1VaEJ6ZE5o" },
  {
    keyword: "STAR BEAT!〜ホシノコドウ〜 - Poppin'Party",
    target: "BV1iAtieREJM",
  },
];
const headers: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://search.bilibili.com/",
  Accept: "application/json, text/plain, */*",
};
interface Video {
  bvid: string;
  title?: string;
  author: string;
  arcurl: string;
}
interface ProbeResult {
  label: string;
  url: string;
  at: string;
  http?: number;
  contentType?: string | null;
  bytes?: number;
  results?: { bvid: string; title?: string; author: string; url: string }[];
  targetFound?: boolean;
  code?: number;
  message?: string;
  numResults?: number;
  numPages?: number;
  preview?: string;
  error?: string;
  cause?: string;
  elapsedMs?: number;
}
interface ProbeReport {
  startedAt: string;
  host: string;
  platform: string;
  node: string;
  transport: string;
  requests: ProbeResult[];
  anonymousCookieNames?: string[];
  finishedAt?: string;
}
const report: ProbeReport = {
  startedAt: new Date().toISOString(),
  host: os.hostname(),
  platform: os.platform(),
  node: process.version,
  transport: "Node native fetch; HTTPS port 443; anonymous; first page",
  requests: [],
};
async function request(
  label: string,
  url: string,
  extra: { keyword?: string; target?: string; signed?: boolean } = {},
) {
  const start = Date.now();
  const row: ProbeResult = {
    label,
    url,
    at: new Date().toISOString(),
    ...extra,
  };
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
    const body = await r.text();
    fs.writeFileSync(path.join(out, `${label}.body.txt`), body);
    Object.assign(row, {
      http: r.status,
      contentType: r.headers.get("content-type"),
      bytes: Buffer.byteLength(body),
    });
    try {
      const j: {
        code?: number;
        message?: string;
        data?: { numResults?: number; numPages?: number; result?: Video[] };
      } = JSON.parse(body);
      Object.assign(row, {
        code: j.code,
        message: j.message,
        numResults: j.data?.numResults,
        numPages: j.data?.numPages,
      });
      if (Array.isArray(j.data?.result)) {
        row.results = j.data.result.map((x) => ({
          bvid: x.bvid,
          title: x.title?.replace(/<[^>]*>/g, ""),
          author: x.author,
          url: x.arcurl,
        }));
        row.targetFound = row.results.some((x) => x.bvid === extra.target);
      }
    } catch {
      row.preview = body.slice(0, 200);
    }
    const cookies = r.headers.getSetCookie?.() || [];
    if (cookies.length)
      headers.Cookie = cookies.map((x) => x.split(";")[0]).join("; ");
  } catch (e) {
    row.error = String(e);
    row.cause = (e as { cause?: Error }).cause?.message;
  }
  row.elapsedMs = Date.now() - start;
  report.requests.push(row);
  console.log(JSON.stringify(row));
}
await request("homepage", "https://www.bilibili.com/");
report.anonymousCookieNames = (headers.Cookie || "")
  .split("; ")
  .map((x) => x.split("=")[0])
  .filter(Boolean);
for (let i = 0; i < cases.length; i++) {
  for (const endpoint of ["search/type", "wbi/search/type"]) {
    const query = new URLSearchParams({
      search_type: "video",
      keyword: cases[i].keyword,
      page: "1",
      page_size: "20",
      order: "totalrank",
    });
    await request(
      `query-${i + 1}-${endpoint.replaceAll("/", "-")}`,
      `https://api.bilibili.com/x/web-interface/${endpoint}?${query}`,
      { ...cases[i], signed: false },
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}
report.finishedAt = new Date().toISOString();
fs.writeFileSync(
  path.join(out, "report.json"),
  JSON.stringify(report, null, 2),
);
