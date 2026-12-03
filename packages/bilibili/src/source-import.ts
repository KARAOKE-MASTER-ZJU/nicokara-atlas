import type {
  BilibiliError,
  BilibiliResult,
  Fetcher,
  SearchAdmission,
  SourceInput,
  SourceKind,
  SourceQuery,
  SourceResult,
  UpstreamEnvelope,
  WbiImages,
} from "./model.js";

interface ParsedSource {
  url?: string;
  mid?: string;
  media_id?: string;
  season_id?: string;
  series_id?: string;
}
interface Owner {
  mid?: string | number;
  name?: string;
}
interface SourceArchive {
  bvid?: string;
  bv_id?: string;
  id?: number | string;
  title?: string;
  upper?: Owner;
  mid?: number | string;
  author?: string;
  duration?: number | string;
  pubtime?: number;
  length?: string;
  created?: number;
  page?: number;
  cid?: number | string;
  pubdate?: number;
}
interface SourceDetails {
  upper?: Owner;
  title?: string;
  name?: string;
  mid?: string | number;
  media_count?: number;
}
interface SourcePageWire {
  v_voucher?: unknown;
  wbi_img?: WbiImages;
  list?: { vlist?: SourceArchive[] };
  page?: { count?: number; total?: number };
  media_list?: SourceArchive[] | null;
  medias?: SourceArchive[];
  archives?: SourceArchive[];
  has_more?: boolean | number;
  info?: SourceDetails;
  meta?: SourceDetails;
  upper?: Owner;
  owner?: Owner;
  staff?: Owner[];
}
import { jsonResult as json } from "./result.js";
import { createHash } from "node:crypto";
import { fetchUpstream } from "./upstream.js";

const uploaderSessions = new WeakMap<
  Fetcher,
  { mid?: string; expiresAt: number }
>();
const sourceUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";
function uploaderLength(seconds: unknown) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}

const mixin = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];
export function signSourceQuery(
  params: Record<string, unknown>,
  images: WbiImages | undefined,
  now = Date.now(),
) {
  const keys = (["img_url", "sub_url"] as const)
    .map(
      (k) =>
        String(images?.[k] || "")
          .split("/")
          .at(-1)
          ?.split(".")[0],
    )
    .join("");
  if (keys.length !== 64) throw Error("无法取得 UP 主视频接口签名，请稍后继续");
  const salt = mixin
    .map((i) => keys[i])
    .join("")
    .slice(0, 32);
  const input: Record<string, unknown> = {
    ...params,
    wts: Math.floor(now / 1000),
  };
  const query = Object.keys(input)
    .sort()
    .map(
      (k) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(String(input[k]).replace(/[!'()*]/g, ""))}`,
    )
    .join("&");
  return (
    query +
    "&w_rid=" +
    createHash("md5")
      .update(query + salt)
      .digest("hex")
  );
}
export function detectImportSource(input: string): SourceInput {
  const text = String(input || "").trim();
  if (/^[1-9]\d*$/.test(text)) return { kind: "uploader", input: text };
  let link;
  try {
    link = new URL(text);
  } catch {
    throw Error("请粘贴完整 Bilibili 链接，或输入 UP 主 UID");
  }
  if (
    !["http:", "https:"].includes(link.protocol) ||
    !/(^|\.)bilibili\.com$/i.test(link.hostname)
  )
    throw Error("请输入 Bilibili 链接");
  let kind: SourceKind;
  if (/^\/video\//i.test(link.pathname)) kind = "video";
  else if (
    link.searchParams.has("fid") ||
    /\/(favlist|medialist\/detail\/ml\d+)(?:\/|$)/i.test(link.pathname) ||
    link.searchParams.get("business") === "space"
  )
    kind = "favorite";
  else if (
    link.searchParams.has("season_id") ||
    link.searchParams.get("type") === "season" ||
    /\/(seasondetail|collectiondetail)(?:\/|$)/i.test(link.pathname)
  )
    kind = "season";
  else if (
    link.searchParams.get("type") === "series" ||
    /\/seriesdetail(?:\/|$)/i.test(link.pathname)
  )
    kind = "series";
  else if (/\/lists\//.test(link.pathname))
    throw Error("合集链接需包含 type=season 或 type=series，请复制完整链接");
  else if (
    link.hostname === "space.bilibili.com" &&
    /^\/\d+(?:\/|$)/.test(link.pathname)
  )
    kind = "uploader";
  else
    throw Error("无法识别来源，请复制视频、UP 主空间、合集或收藏夹的完整链接");
  parseImportSource(kind, text);
  return { kind, input: text };
}
export function parseImportSource(
  kind: "video",
  input: string,
): { url: string };
export function parseImportSource(
  kind: string | null | undefined,
  input: string | null | undefined,
): ParsedSource;
export function parseImportSource(
  kind: string | null | undefined,
  input: string | null | undefined,
): ParsedSource {
  let link;
  const text = String(input || "").trim();
  if (!["video", "uploader", "season", "series", "favorite"].includes(kind!))
    throw Error("请选择导入来源");
  if (/^[1-9]\d*$/.test(text)) {
    if (kind === "uploader") return { mid: text };
    if (kind === "favorite") return { media_id: text };
    throw Error("合集请粘贴完整空间合集链接（包含 UP 主 UID）");
  }
  try {
    link = new URL(text);
  } catch {
    throw Error("请输入 UID、收藏夹 ID 或完整 Bilibili 链接");
  }
  if (
    !["http:", "https:"].includes(link.protocol) ||
    !/(^|\.)bilibili\.com$/i.test(link.hostname)
  )
    throw Error("请输入 Bilibili 链接");
  if (kind === "video") {
    const id = link.pathname.match(
      /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i,
    )?.[1];
    if (!id) throw Error("请输入完整 Bilibili 视频链接");
    return { url: `https://www.bilibili.com/video/${id}/` };
  }
  const mid = link.pathname.match(/^\/(\d+)(?:\/|$)/)?.[1];
  const id =
    kind === "favorite"
      ? link.searchParams.get("fid") ||
        link.pathname.match(/\/medialist\/detail\/ml(\d+)/)?.[1] ||
        (link.searchParams.get("business") === "space"
          ? link.searchParams.get("business_id")
          : null)
      : link.searchParams.get(kind === "series" ? "sid" : "season_id") ||
        link.searchParams.get("sid") ||
        link.pathname.match(/\/lists\/(\d+)/)?.[1];
  const valid = (v: string | null | undefined): v is string =>
    /^[1-9]\d*$/.test(v || "");
  if (kind === "uploader" && valid(mid)) return { mid };
  if (kind === "favorite" && valid(id)) return { media_id: id };
  if (["season", "series"].includes(kind!) && valid(mid) && valid(id))
    return { mid, [kind === "season" ? "season_id" : "series_id"]: id };
  throw Error(
    kind === "favorite"
      ? "收藏夹链接需包含 fid；也可输入收藏夹 ID"
      : "请粘贴对应的 UP 主空间或合集链接",
  );
}

/**
 * 读取指定 B 站来源（UP 主投稿/收藏夹/合集/视频列表）的一页视频，或仅查询来源元信息
 * @param query 来源类型、链接/ID、页码、UP 主分页游标（after）和是否仅查元信息（metadata）
 * @param io 上游 fetcher 和限速策略
 * @returns 带 HTTP 状态码的分页结果（视频列表、总页数、游标与来源信息）
 */
export async function readSourcePage(
  {
    kind,
    input,
    page,
    after,
    metadata = false,
    signal = new AbortController().signal,
  }: SourceQuery,
  {
    fetcher = fetchUpstream,
    policy,
  }: { fetcher?: Fetcher; policy: SearchAdmission },
): Promise<BilibiliResult<SourceResult>> {
  const pn = Number(page || 1);
  let source;
  try {
    source = parseImportSource(kind, input);
    if (!Number.isInteger(pn) || pn < 1 || pn > 10000) throw Error("页码无效");
  } catch (error) {
    return json({ message: (error as Error).message }, 400);
  }
  if (
    after !== undefined &&
    (kind !== "uploader" || pn === 1 || !/^[1-9]\d{0,19}$/.test(after))
  )
    return json({ message: "来源分页游标无效" }, 400);
  const headers = {
    Referer:
      kind === "uploader"
        ? `https://space.bilibili.com/${source.mid}/upload/video`
        : "https://www.bilibili.com/",
    "User-Agent": sourceUserAgent,
    Accept: "application/json, text/plain, */*",
  };
  const get = async (path: string, params: string | Record<string, unknown>) =>
    policy.run(async () => {
      const response = await fetcher(
        "https://api.bilibili.com" +
          path +
          "?" +
          (typeof params === "string"
            ? params
            : new URLSearchParams(params as Record<string, string>)),
        { signal, headers },
      );
      if (!response.ok)
        throw Object.assign(
          Error("来源读取失败：HTTP " + response.status + "；请稍后继续"),
          { searchRejected: [412, 429].includes(response.status) },
        );
      const raw: unknown = await response.json();
      const body = raw as UpstreamEnvelope<SourcePageWire>;
      // 只有来源本身消失才会终止订阅。列表里的单个视频删除、或另一次查询失败，都不能据此判定整个来源已失效。
      if (
        body.code === -404 &&
        !body.data?.v_voucher &&
        [
          "/x/polymer/web-space/seasons_archives_list",
          "/x/series/archives",
          "/x/series/series",
          "/x/v3/fav/resource/list",
        ].includes(path)
      ) {
        const label =
          kind === "favorite"
            ? "收藏夹"
            : kind === "series"
              ? "视频列表"
              : "合集";
        throw Object.assign(
          Error(label + "不存在或已删除，请移除该订阅或更换来源链接。"),
          { code: "SOURCE_NOT_FOUND", retryable: false, upstreamCode: -404 },
        );
      }
      if (
        !response.ok ||
        (body.code !== 0 &&
          !(
            path === "/x/web-interface/nav" &&
            body.code === -101 &&
            body.data?.wbi_img
          )) ||
        body.data?.v_voucher ||
        response.headers.get("x-bili-gaia-vvoucher")
      )
        throw Object.assign(
          Error(
            "来源读取失败：" +
              (body.message || response.status) +
              "；请确认来源公开后稍后继续",
          ),
          {
            searchRejected:
              [412, 429].includes(response.status) ||
              [-352, -412].includes(body.code) ||
              !!body.data?.v_voucher ||
              !!response.headers.get("x-bili-gaia-vvoucher"),
          },
        );
      return body.data;
    }, signal);
  try {
    let data!: SourcePageWire,
      rows: SourceArchive[] | null | undefined,
      total: number | null | undefined,
      hasMore: boolean | number | undefined,
      nextSourceCursor: string | undefined;
    if (kind === "uploader") {
      const session = uploaderSessions.get(fetcher);
      let fallback =
        !!after ||
        (session?.mid === source.mid && session!.expiresAt > Date.now());
      if (!fallback) {
        try {
          const nav = await get("/x/web-interface/nav", "");
          data = await get(
            "/x/space/wbi/arc/search",
            signSourceQuery(
              { ...source, pn, ps: 30, order: "pubdate", platform: "web" },
              nav.wbi_img,
            ),
          );
          rows = data.list?.vlist;
          total = Number(data.page?.count);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error as BilibiliError).searchRejected) throw error;
          fallback = true;
        }
      }
      if (fallback) {
        // The public playback list uses an archive ID cursor, not a page number.
        // Old jobs without a saved cursor replay preceding list pages once.
        let oid = after || "",
          page = after ? pn : 1;
        for (; page <= pn; page++) {
          data = await get("/x/v2/medialist/resource/list", {
            type: 1,
            biz_id: source.mid,
            otype: 2,
            ps: 30,
            direction: false,
            desc: true,
            sort_field: 1,
            tid: 0,
            with_current: false,
            ...(oid ? { oid } : {}),
          });
          // Counts include inaccessible uploads and can change between requests.
          // A short page is not terminal: follow its cursor until has_more=false.
          rows =
            data.media_list === null && data.has_more === false
              ? []
              : data.media_list;
          if (
            typeof data.has_more !== "boolean" ||
            !Array.isArray(rows) ||
            rows.length > 30 ||
            (!rows.length && data.has_more) ||
            rows.some(
              (row) =>
                !/^BV[0-9A-Za-z]{10}$/.test(row.bv_id || "") ||
                !/^[1-9]\d*$/.test(String(row.id)) ||
                !/^[1-9]\d*$/.test(String(row.upper?.mid)),
            )
          )
            throw Error("UP 主备用视频列表分页不完整，请稍后继续");
          if (new Set(rows.map((row) => row.bv_id)).size !== rows.length)
            throw Error("UP 主备用视频列表包含重复视频，请稍后继续");
          for (const row of rows) {
            if (String(row.upper!.mid) === source.mid) continue;
            // Collaborations appear in a participant's space under the lead UP's ID.
            const view = await get("/x/web-interface/view", {
              bvid: row.bv_id,
            });
            if (
              !view.staff?.some((member) => String(member.mid) === source.mid)
            )
              throw Error(
                "UP 主备用视频列表包含非本人或联合投稿的视频，请稍后继续",
              );
          }
          hasMore = data.has_more;
          total = page === 1 && !hasMore ? rows.length : null;
          const next = String(rows.at(-1)?.id || "");
          if (rows.length && next === oid)
            throw Error("UP 主备用视频列表游标未推进，请稍后继续");
          oid = next;
          if (!hasMore && page < pn)
            throw Error("UP 主备用视频列表游标已超出公开范围，请重新导入");
        }
        nextSourceCursor = oid;
        rows = rows!.map((row) => ({
          bvid: row.bv_id,
          title: row.title,
          mid: row.upper!.mid,
          author: row.upper!.name,
          length: uploaderLength(row.duration),
          created: row.pubtime,
        }));
        uploaderSessions.set(fetcher, {
          mid: source.mid,
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
      }
      if (!Array.isArray(rows)) {
        if (total === 0) rows = [];
        else throw Error("来源未返回视频列表，请稍后继续");
      }
    } else if (kind === "favorite") {
      data = await get("/x/v3/fav/resource/list", {
        ...source,
        pn,
        ps: 20,
        order: "mtime",
        type: 0,
      });
      rows = data.medias;
      total = Number(data.info?.media_count);
      hasMore = data.has_more;
    } else if (kind === "season") {
      data = await get("/x/polymer/web-space/seasons_archives_list", {
        ...source,
        page_num: pn,
        page_size: 30,
        sort_reverse: false,
      });
      rows = data.archives;
      total = Number(data.page?.total);
    } else {
      data = await get("/x/series/archives", {
        ...source,
        pn,
        ps: 30,
        only_normal: true,
        sort: "desc",
      });
      rows = data.archives;
      total = Number(data.page?.total);
    }
    if (
      metadata &&
      ["favorite", "season", "series", "uploader"].includes(kind!)
    ) {
      if (kind === "series")
        data = {
          ...data,
          ...(await get("/x/series/series", { series_id: source.series_id })),
        };
      const info = data.info || data.meta || {},
        upper = info.upper || data.upper || {};
      let ownerId = String(upper.mid || info.mid || source.mid || ""),
        ownerName = String(upper.name || "");
      if (kind === "uploader") {
        ownerId = source.mid!;
        ownerName = String(
          rows!.find((row) => String(row.mid) === ownerId && row.author)
            ?.author || "",
        );
      }
      if (!ownerName && rows?.[0]?.bvid) {
        // The collection metadata is already valid. An optional member lookup
        // must not turn its missing owner name into a failed collection refresh.
        try {
          const view = await get("/x/web-interface/view", {
            bvid: rows[0].bvid,
          });
          if (!ownerId || String(view.owner?.mid) === ownerId) {
            ownerId = String(view.owner?.mid || ownerId);
            ownerName = String(view.owner?.name || "");
          }
        } catch {
          signal.throwIfAborted();
        }
      }
      const title =
        kind === "uploader"
          ? (ownerName || "UID " + ownerId) + " 的全部视频"
          : String(info.title || info.name || "");
      if (!title) throw Error("来源未返回收藏集名称，请稍后重试");
      return json({
        sourceInfo: {
          title,
          ownerName,
          ownerId,
          kind: kind as SourceKind,
          count: Number.isFinite(total) ? total! : null,
          collectedAt: new Date().toISOString(),
        },
      });
    }
    // An absent list is not a successful empty page.
    if (!Array.isArray(rows)) {
      if (total === 0) rows = [];
      else throw Error("来源未返回视频列表，请稍后继续");
    }
    const size = kind === "favorite" ? 20 : 30;
    const finished =
      typeof hasMore === "boolean" || hasMore === 0 || hasMore === 1
        ? !hasMore
        : Number.isFinite(total)
          ? pn * size >= total!
          : rows.length < size;
    if (!rows.length && !finished) throw Error("分页结果不完整，请稍后继续");
    return json({
      ...(nextSourceCursor ? { nextSourceCursor } : {}),
      items: rows.map((row) => ({
        bvid: row.bvid,
        title: row.title || "",
        sourceSignature: JSON.stringify([
          row.title || "",
          row.duration ?? (kind === "uploader" ? row.length : null) ?? null,
          row.page ?? null,
          row.cid ?? null,
          row.pubdate ?? (kind === "uploader" ? row.created : null) ?? null,
        ]),
        unavailable:
          !/^BV[0-9A-Za-z]{10}$/.test(row.bvid || "") ||
          row.title === "已失效视频",
      })),
      page: pn,
      total: Number.isFinite(total) ? total! : null,
      finished,
    });
  } catch (cause) {
    const error = cause as BilibiliError;
    signal.throwIfAborted();
    return json(
      {
        message: error.message,
        code: error.code,
        retryable: error.retryable !== false,
        upstreamCode: error.upstreamCode,
      },
      error.code === "SOURCE_NOT_FOUND" ? 410 : 502,
    );
  }
}
