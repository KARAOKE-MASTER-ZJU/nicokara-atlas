import type {
  BilibiliError,
  BilibiliResult,
  SeasonCollection,
  SourceInput,
  SourceItem,
  SourceKind,
  SourceQuery,
  SourceResult,
  UpstreamEnvelope,
  VideoResponse,
} from "./model.js";
import type { BilibiliGateway } from "./gateway.js";
import { readUserCard } from "./user-card.js";

interface ParsedSource {
  url?: string;
  mid?: string;
  media_id?: string;
  season_id?: string;
  series_id?: string;
}
interface SourceArchive {
  bvid?: string;
  bv_id?: string;
  id?: number | string;
  title?: string;
  duration?: number | string;
  page?: number;
  // UP 主投稿列表自带每个分 P 的编号和标题
  pages?: { id?: number | string; title?: string }[] | null;
  cids?: number[];
  // 收藏夹条目的失效标记：0 正常，1 其他原因删除，9 UP 主自己删除
  attr?: number;
}
interface SourcePageWire {
  page?: { total?: number };
  media_list?: SourceArchive[] | null;
  total_count?: number;
  medias?: SourceArchive[] | null;
  archives?: SourceArchive[];
  has_more?: boolean | number;
  info?: { media_count?: number; title?: string } | null;
  meta?: { name?: string } | null;
}
import { jsonResult as json } from "./result.js";

// 正常的投稿空页用 null。已有游标说明前面读到过投稿，总数归零时不能据此结束。
function suspiciousUploaderEnd(data: SourcePageWire | null, page: number) {
  if (data?.has_more !== false) return false;
  if (data.media_list === null)
    return page > 1 && !(Number(data.total_count) > 0);
  return Array.isArray(data.media_list) && data.media_list.length === 0;
}

const favoriteListPath = "/x/v3/fav/resource/list";
const favoriteInfoPath = "/x/v3/fav/folder/info";
const titleText = (value: unknown) =>
  typeof value === "string" ? value.trim() || undefined : undefined;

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

/** 添加订阅时识别名称。系列的分页接口只返回视频，名称要从系列元数据读取。 */
export async function readSourceTitle(
  gateway: BilibiliGateway,
  kind: Exclude<SourceKind, "video">,
  input: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (kind === "uploader") {
    const { mid } = parseImportSource(kind, input);
    return (await readUserCard(gateway, mid!, signal))?.name;
  }
  if (kind === "series") {
    const { series_id } = parseImportSource(kind, input);
    const { data } = await gateway.get<
      UpstreamEnvelope<Pick<SourcePageWire, "meta"> | null>
    >(
      "https://api.bilibili.com/x/series/series?" +
        new URLSearchParams({ series_id: series_id! }),
      { label: "列表名称", signal },
    );
    return titleText(data?.meta?.name);
  }
  const { body } = await readSourcePage(
    { kind, input, page: 1, signal },
    gateway,
  );
  return body.title;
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
  // UP 主列表第 2 页起按上一页给的游标读，其他来源只按页码。
  if (
    kind === "uploader" && pn > 1
      ? !/^[1-9]\d{0,19}$/.test(after ?? "")
      : after !== undefined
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
  ) => {
    const body = await gateway.get<UpstreamEnvelope<T>>(
      "https://api.bilibili.com" +
        path +
        "?" +
        new URLSearchParams(params as Record<string, string>),
      {
        label: "来源",
        signal,
        referer,
        allowedCodes: missingCodes(path),
        suspicious:
          kind === "uploader"
            ? (body) => suspiciousUploaderEnd(body.data, pn)
            : undefined,
      },
    );
    if (body.code !== 0) throw sourceNotFound(body.code);
    return body.data;
  };
  try {
    let title: string | undefined,
      rows: SourceArchive[] | null | undefined,
      total: number | null | undefined,
      hasMore: boolean | number | undefined,
      nextSourceCursor: string | undefined;
    if (kind === "uploader") {
      // The public playback list uses an archive ID cursor, not a page number.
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
        ...(after ? { oid: after } : {}),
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
            !/^[1-9]\d*$/.test(String(row.id)),
        )
      )
        throw Error("UP 主视频列表分页不完整，请稍后继续");
      if (new Set(rows.map((row) => row.bv_id)).size !== rows.length)
        throw Error("UP 主视频列表包含重复视频，请稍后继续");
      hasMore = data.has_more;
      total = pn === 1 && !hasMore ? rows.length : null;
      const next = String(rows.at(-1)?.id || "");
      if (rows.length && next === after)
        throw Error("UP 主视频列表游标未推进，请稍后继续");
      nextSourceCursor = next || undefined;
      rows = rows!.map((row) => {
        // 列表里的分 P 编号就是 cid，扫描时据此判断库里是不是已经收全
        const cids = (row.pages ?? []).map((part) => Number(part?.id));
        return {
          bvid: row.bv_id,
          title: row.title,
          ...(cids.length && cids.every(Number.isSafeInteger) ? { cids } : {}),
        };
      });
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
      title = titleText(data?.info?.title);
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
      title = titleText(data.meta?.name);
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
      ...(title ? { title } : {}),
      ...(nextSourceCursor ? { nextSourceCursor } : {}),
      items: rows.map((row) => {
        // 收藏夹同时提供总时长和分 P 数（page），缺少时长时仍可按条数补收。
        const partCount = Number(row.page);
        const duration = Number(row.duration);
        return {
          bvid: row.bvid,
          title: row.title || "",
          ...(row.cids?.length ? { cids: row.cids } : {}),
          ...((kind === "favorite" || kind === "series" || kind === "season") &&
          Number.isSafeInteger(duration) &&
          duration > 0
            ? { duration }
            : {}),
          ...(kind === "favorite" &&
          Number.isSafeInteger(partCount) &&
          partCount > 0
            ? { partCount }
            : {}),
          // 只有收藏夹带 attr；其他列表靠 BV 号和标题判断
          unavailable:
            !/^BV[0-9A-Za-z]{10}$/.test(row.bvid || "") ||
            row.title === "已失效视频" ||
            (kind === "favorite" && [1, 9].includes(Number(row.attr))),
        };
      }),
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

/** 一个分 P 目录：每一条都要有正整数 cid，且同一个合集里不能重复 */
function partCids(pages: readonly { cid?: number | string }[] | undefined) {
  const cids = (pages ?? []).map((part) => Number(part?.cid));
  return cids.length &&
    cids.every((cid) => Number.isSafeInteger(cid) && cid > 0) &&
    new Set(cids).size === cids.length
    ? cids
    : null;
}

/**
 * 合集一次读全：视频详情里的合集面板（ugc_season）带整个合集的每一集，
 * 每集自带完整分 P，所以读任意一个成员就能拿到全部，不用再翻列表。
 * 第一次不知道读哪个视频时，先读列表第一页拿第一个成员。
 * 拿不到合集、总数对不上或有分 P 读不全时不给 items，调用方退回逐页读列表。
 */
export async function readSeasonCollection(
  gateway: BilibiliGateway,
  {
    input,
    anchor,
    signal,
  }: { input: string; anchor?: string; signal?: AbortSignal },
): Promise<SeasonCollection> {
  const { mid, season_id } = parseImportSource("season", input);
  const referer = `https://space.bilibili.com/${mid}/lists/${season_id}?type=season`;
  let title: string | undefined;
  let member = anchor;
  if (!member) {
    const body = await gateway.get<UpstreamEnvelope<SourcePageWire>>(
      "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?" +
        new URLSearchParams({
          mid: mid!,
          season_id: season_id!,
          page_num: "1",
          page_size: "30",
          sort_reverse: "false",
        }),
      { label: "合集", signal, referer, allowedCodes: [-404] },
    );
    if (body.code !== 0) return {};
    title = titleText(body.data?.meta?.name);
    member = (body.data?.archives ?? []).find((row) =>
      /^BV[0-9A-Za-z]{10}$/.test(row.bvid || ""),
    )?.bvid;
    if (!member) return { title };
  }
  const view = await gateway.get<VideoResponse>(
    "https://api.bilibili.com/x/web-interface/wbi/view",
    {
      label: "合集详情",
      signal,
      referer,
      sign: { bvid: member },
      allowedCodes: [-404, 62002, 62004, 62012],
    },
  );
  const season = view.code === 0 ? view.data?.ugc_season : undefined;
  // 读到的不是这个合集（成员被移出、改成别的合集）就不算数
  if (!season || String(season.id ?? "") !== String(season_id))
    return { title };
  const episodes = (season.sections ?? []).flatMap(
    (section) => section?.episodes ?? [],
  );
  const expected = Number(season.ep_count);
  if (!episodes.length) return { title };
  if (Number.isFinite(expected) && expected > 0 && expected !== episodes.length)
    return { title };
  const items: SourceItem[] = [];
  for (const episode of episodes) {
    const bvid = episode?.bvid;
    const cids = partCids(episode?.pages);
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid || "") || !cids) return { title };
    items.push({ bvid, title: episode.title || "", cids });
  }
  if (new Set(items.map((item) => item.bvid)).size !== items.length)
    return { title };
  return {
    ...(season.title || title ? { title: season.title || title } : {}),
    anchor: member,
    items,
  };
}
