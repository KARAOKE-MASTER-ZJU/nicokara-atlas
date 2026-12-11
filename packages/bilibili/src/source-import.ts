import type {
  BilibiliError,
  BilibiliResult,
  SourceInput,
  SourceKind,
  SourceQuery,
  SourceResult,
  UpstreamEnvelope,
} from "./model.js";
import type { BilibiliGateway } from "./gateway.js";
import { readVideoDetails } from "./video-details.js";

interface ParsedSource {
  url?: string;
  mid?: string;
  media_id?: string;
  season_id?: string;
  series_id?: string;
}
interface Owner {
  mid?: string | number;
}
interface SourceArchive {
  bvid?: string;
  bv_id?: string;
  id?: number | string;
  title?: string;
  upper?: Owner;
  duration?: number | string;
  pubtime?: number;
  length?: string;
  created?: number;
  page?: number;
  cid?: number | string;
  pubdate?: number;
}
interface SourcePageWire {
  list?: { vlist?: SourceArchive[] };
  page?: { count?: number; total?: number };
  media_list?: SourceArchive[] | null;
  medias?: SourceArchive[] | null;
  archives?: SourceArchive[];
  has_more?: boolean | number;
  info?: { media_count?: number } | null;
}
import { jsonResult as json } from "./result.js";

const uploaderSessions = new WeakMap<
  BilibiliGateway,
  { mid?: string; expiresAt: number }
>();
const favoriteListPath = "/x/v3/fav/resource/list";
const favoriteInfoPath = "/x/v3/fav/folder/info";
function uploaderLength(seconds: unknown) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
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
 * 读取指定 B 站来源（UP 主投稿/收藏夹/合集/视频列表）的一页视频
 * @param query 来源类型、链接/ID、页码和 UP 主分页游标（after）
 * @param gateway B 站请求出口
 * @returns 带 HTTP 状态码的分页结果（视频列表、总条数、结束标记和后续游标）
 */
export async function readSourcePage(
  {
    kind,
    input,
    page,
    after,
    signal = new AbortController().signal,
  }: SourceQuery,
  gateway: BilibiliGateway,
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
  const referer =
    kind === "uploader"
      ? `https://space.bilibili.com/${source.mid}/upload/video`
      : undefined;
  const sourceNotFound = (upstreamCode: number) => {
    const label =
      kind === "favorite" ? "收藏夹" : kind === "series" ? "视频列表" : "合集";
    return Object.assign(
      Error(label + "不存在或已删除，请移除该订阅或更换来源链接。"),
      {
        code: "SOURCE_NOT_FOUND",
        retryable: false,
        upstreamCode,
      },
    );
  };
  // 只有来源本身消失才返回失效标记。列表里的单个视频删除，并不代表来源已失效。
  const missingCodes = (path: string) =>
    path === favoriteInfoPath
      ? [-404, 11010]
      : [
            "/x/polymer/web-space/seasons_archives_list",
            "/x/series/archives",
            favoriteListPath,
          ].includes(path)
        ? [-404]
        : [];
  const get = async <T extends SourcePageWire | null = SourcePageWire>(
    path: string,
    params: Record<string, unknown>,
    { signed = false } = {},
  ) => {
    const url = "https://api.bilibili.com" + path;
    const body = await gateway.get<UpstreamEnvelope<T>>(
      signed
        ? url
        : url + "?" + new URLSearchParams(params as Record<string, string>),
      {
        label: "来源",
        signal,
        referer,
        sign: signed ? params : undefined,
        allowedCodes: missingCodes(path),
      },
    );
    if (body.code !== 0) throw sourceNotFound(body.code);
    return body.data;
  };
  try {
    let rows: SourceArchive[] | null | undefined,
      total: number | null | undefined,
      hasMore: boolean | number | undefined,
      nextSourceCursor: string | undefined;
    if (kind === "uploader") {
      const session = uploaderSessions.get(gateway);
      let fallback =
        !!after ||
        (session?.mid === source.mid && session!.expiresAt > Date.now());
      if (!fallback) {
        try {
          const data = await get(
            "/x/space/wbi/arc/search",
            { ...source, pn, ps: 30, order: "pubdate", platform: "web" },
            { signed: true },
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
          const data = await get("/x/v2/medialist/resource/list", {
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
            const view = await readVideoDetails(gateway, row.bv_id!, {
              signal,
            });
            if (
              !view.data?.staff?.some(
                (member) => String(member.mid) === source.mid,
              )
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
          length: uploaderLength(row.duration),
          created: row.pubtime,
        }));
        uploaderSessions.set(gateway, {
          mid: source.mid,
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
      }
    } else if (kind === "favorite") {
      const data = await get<SourcePageWire | null>(favoriteListPath, {
        ...source,
        pn,
        ps: 20,
        order: "mtime",
        type: 0,
      });
      // 空收藏夹仍带 info；列表缺少收藏夹信息时，查详情区分来源失效和临时读不到。
      if (data === null || (data?.info === null && data.medias === null)) {
        const folder = await get<SourcePageWire | null>(favoriteInfoPath, {
          media_id: source.media_id,
        });
        // 无效 ID 在两个接口都返回 code=0、data=null；缺字段不算这个信号。
        if (data === null && folder === null) throw sourceNotFound(0);
        throw Error("收藏夹未返回视频列表，请稍后继续");
      }
      rows = data?.medias;
      total = Number(data?.info?.media_count);
      hasMore = data?.has_more;
    } else if (kind === "season") {
      const data = await get("/x/polymer/web-space/seasons_archives_list", {
        ...source,
        page_num: pn,
        page_size: 30,
        sort_reverse: false,
      });
      rows = data.archives;
      total = Number(data.page?.total);
    } else {
      const data = await get("/x/series/archives", {
        ...source,
        pn,
        ps: 30,
        only_normal: true,
        sort: "desc",
      });
      rows = data.archives;
      total = Number(data.page?.total);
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
