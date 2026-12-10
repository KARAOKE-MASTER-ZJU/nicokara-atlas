import type { Pool } from "pg";
import type { DetailedVideo, SourceResult } from "@atlas/bilibili";
import type { CatalogChange } from "@atlas/shared/rules/catalog";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import { rememberUploader } from "@/modules/catalog/repository.js";
import { recordSubmission } from "@/modules/status/runs.js";
import {
  checkId,
  fail,
  isRecord,
  newId,
  requireEditor,
} from "@/modules/catalog/model.js";
import { karaokeDoubts } from "@atlas/shared/rules/karaoke";
import { inferVocal } from "@atlas/shared/rules/vocal-rules";
import { matchSong, partText, titleCandidates } from "./match.js";
import type { SongIdentity } from "./match.js";
import { parseSubmission } from "./links.js";

/** 读取一个视频的详情（全部分 P、UP 主、排序权重）；失败时抛错 */
export type VideoReader = (
  id: string,
  signal?: AbortSignal,
) => Promise<DetailedVideo>;
/** 读取合集 / 收藏夹 / UP 主投稿列表的一页 */
export type SourceReader = (query: {
  kind: string;
  input: string;
  page: number;
  after?: string;
  signal?: AbortSignal;
}) => Promise<SourceResult>;

/** 视频是否还在：ok 带现有分 P；gone 为确定失效；unknown 为这次没能确认（不改动） */
export type Availability =
  | {
      readonly status: "ok";
      readonly pages: readonly {
        readonly cid: number;
        readonly page: number;
      }[];
    }
  | { readonly status: "gone"; readonly reason: string }
  | { readonly status: "unknown" };
export type AvailabilityReader = (
  bvid: string,
  signal?: AbortSignal,
) => Promise<Availability>;

export interface SubmissionReaders {
  readonly video: VideoReader;
  readonly source: SourceReader;
  readonly availability: AvailabilityReader;
}

export type PartResult =
  | {
      readonly bvid: string;
      readonly cid: number;
      readonly page: number;
      // rejected：这个分 P 之前被管理员排除过，不再收录（可在审核页撤销排除）
      readonly status: "created" | "exists" | "rejected";
      readonly id: string;
      readonly songId: string | null;
      readonly title: string;
      // 没挂上歌、但曲库里有同名歌曲时，列出来让用户确认要不要挂
      readonly candidates?: readonly {
        id: string;
        title: string;
        artists: readonly string[];
      }[];
    }
  | {
      readonly link: string;
      readonly page?: number;
      readonly status: "failed";
      readonly message: string;
    };

const MAX_LINKS = 5;

/**
 * 收录资源：读取视频详情，逐个分 P 匹配歌曲、标注人声与 LIVE，写入曲库
 * - 已收录的分 P 按 cid 更新序号并返回已有记录；被排除过的返回 rejected，不再收录；
 *   待入库的分 P 被人手动添加时直接放进曲库（写成已审核），按新收录返回
 * - 指定 songId 时，单 P 视频或指定了分 P 的链接直接挂到这首歌；多 P 视频仍按规则匹配
 * - 人手动添加的写成已审核（审核只用来确认机器的判断，见 docs/redesign.md §4）
 * - 一个视频失败不影响同一请求里的其他视频
 */
export async function submitLinks(
  pool: Pool,
  input: unknown,
  actor: Actor,
  readers: SubmissionReaders,
  signal?: AbortSignal,
): Promise<{ results: PartResult[] }> {
  requireEditor(actor);
  if (!isRecord(input) || !Array.isArray(input.links) || !input.links.length)
    throw fail(400, "请粘贴要收录的视频链接");
  if (input.links.length > MAX_LINKS)
    throw fail(400, `一次最多提交 ${MAX_LINKS} 个视频`);
  const songId =
    input.songId === undefined || input.songId === null
      ? null
      : checkId(input.songId, "歌曲");
  const targets = input.links.map((line) => {
    if (typeof line !== "string") throw fail(400, "链接格式不正确");
    const target = parseSubmission(line);
    if (target.kind !== "video")
      throw fail(400, "合集、收藏夹和 UP 主链接请先展开成视频列表");
    return { line, ...target };
  });

  const results = await collectVideos(pool, targets, {
    actor,
    readers,
    // 人手动添加的直接算已审核；订阅扫描收录的才等人确认（docs/redesign.md §4）
    status: "reviewed",
    songId,
    source: "submission",
    signal,
  });
  await recordSubmission(pool, actor, results);
  return { results };
}

/**
 * 收录流水线本体：读详情 → 逐个分 P 去重、匹配、标注 → 写入
 * 网页提交和订阅扫描共用。机器收录（status 为 unreviewed）时，
 * 不太像卡拉 OK 的分 P 写成待确认（pending），确认前不显示
 * @param targets 视频（id 为 BV 或 av 号；page 为空表示全部分 P）
 */
export async function collectVideos(
  pool: Pool,
  targets: readonly { line: string; id: string; page: number | null }[],
  {
    actor,
    readers,
    status = "unreviewed",
    songId = null,
    source,
    signal,
  }: {
    actor: Actor;
    readers: SubmissionReaders;
    status?: "reviewed" | "unreviewed";
    songId?: string | null;
    source: string;
    signal?: AbortSignal;
  },
): Promise<PartResult[]> {
  const songs = (
    await pool.query<SongIdentity>(
      "SELECT id,title,artists,aliases FROM songs WHERE status<>'excluded'",
    )
  ).rows;
  const forced = songId ? songs.find((song) => song.id === songId) : null;
  if (songId && !forced) throw fail(400, "歌曲不存在", "SONG_MISSING");

  const results: PartResult[] = [];
  for (const target of targets) {
    let video: DetailedVideo;
    try {
      video = await readers.video(target.id, signal);
    } catch (error) {
      signal?.throwIfAborted();
      results.push({
        link: target.line,
        status: "failed",
        message: (error as Error).message || "视频详情读取失败",
      });
      continue;
    }
    // 登记 UP 主（名字以最近一次读到的为准）
    const uploaderMid = Number(video.uploaderId) || null;
    if (uploaderMid)
      await rememberUploader(pool, uploaderMid, video.author ?? "");
    const parts =
      target.page === null
        ? video.parts
        : video.parts.filter((part) => Number(part.page) === target.page);
    if (!parts.length) {
      results.push({
        link: target.line,
        page: target.page ?? undefined,
        status: "failed",
        message: "视频没有这个分 P",
      });
      continue;
    }
    const { rows } = await pool.query<{
      cid: string;
      page: number;
      id: string;
      song_id: string | null;
      status: string;
    }>("SELECT cid,page,id,song_id,status FROM videos WHERE bvid=$1", [
      video.bvid,
    ]);
    const existing = new Map(rows.map((row) => [Number(row.cid), row]));
    const changes: CatalogChange[] = [];
    // 需要写库的结果在整批提交成功后才返回。
    const written: PartResult[] = [];
    const selectedSong =
      target.page !== null || video.parts.length === 1 ? forced : null;
    for (const part of parts) {
      const page = Number(part.page);
      const partTitle = String(part.part ?? "");
      const title = partText(video.title, partTitle, video.parts.length);
      const cid = Number(part.cid);
      const known = existing.get(cid);
      if (known) {
        // 人手动添加待入库的分 P 时直接通过审核，可以同时补挂指定的歌曲。
        const approve = known.status === "pending" && status === "reviewed";
        const attach = approve && !known.song_id ? selectedSong : null;
        const result: PartResult = {
          bvid: video.bvid,
          cid,
          page,
          status: approve
            ? "created"
            : known.status === "rejected"
              ? "rejected"
              : "exists",
          id: known.id,
          songId: known.song_id ?? attach?.id ?? null,
          title,
        };
        if (approve || known.page !== page) {
          changes.push({
            type: "video.update",
            id: known.id,
            data: {
              page,
              ...(approve ? { status: "reviewed" } : {}),
              ...(attach ? { songId: attach.id } : {}),
            },
          });
          written.push(result);
        } else {
          results.push(result);
        }
        continue;
      }
      const song = selectedSong ?? matchSong(songs, title);
      const id = newId("v");
      const sourceTags = (video.tags ?? []).slice(0, 50);
      const durationSec = Number(part.duration) || null;
      changes.push({
        type: "video.create",
        id,
        data: {
          bvid: video.bvid,
          page,
          cid,
          title: video.title,
          partTitle: video.parts.length > 1 ? partTitle : "",
          uploaderMid,
          durationSec,
          priority: Number(video.videoWeight) || 0,
          // 机器收录时，不像卡拉 OK 的先待确认、不显示（docs/redesign.md §4）
          status:
            status === "unreviewed" &&
            karaokeDoubts({
              title: video.title,
              partTitle,
              sourceTags,
              durationSec,
            }).length
              ? "pending"
              : status,
          songId: song?.id ?? null,
          // 人声：多 P 看分 P 标题，单 P 看视频标题（单 P 的分 P 名常是文件名）
          vocal: inferVocal(
            video.title,
            video.parts.length > 1 ? partTitle : "",
          ),
          source,
          sourceTags,
        },
      });
      written.push({
        bvid: video.bvid,
        cid,
        page,
        status: "created",
        id,
        songId: song?.id ?? null,
        title,
        ...(song
          ? {}
          : {
              candidates: titleCandidates(songs, title).map(
                ({ id, title, artists }) => ({ id, title, artists }),
              ),
            }),
      });
    }
    if (!changes.length) continue;
    try {
      // 资源信息是刚从 B 站读来的；人手动添加待入库的同一分 P 时会把它标为通过（见 changes.ts 的 approve）
      await applyChanges(pool, changes, actor, { collected: true });
      // 刚读过视频详情，等于检查过一次可用性，失效检查不必马上再查
      const createdIds = written.flatMap((item) =>
        item.status === "created" ? [item.id] : [],
      );
      if (createdIds.length)
        await pool.query(
          "UPDATE videos SET checked_at=now() WHERE id=ANY($1)",
          [createdIds],
        );
      results.push(...written);
    } catch (error) {
      results.push({
        link: target.line,
        status: "failed",
        message: (error as Error).message,
      });
    }
  }
  return results;
}

/**
 * 展开合集 / 收藏夹 / UP 主链接的一页，返回其中的视频；网页按页取完后分批提交
 * @param input { link, page?, after? }
 */
export async function expandLink(
  input: unknown,
  actor: Actor,
  readers: SubmissionReaders,
  signal?: AbortSignal,
) {
  requireEditor(actor);
  if (!isRecord(input) || typeof input.link !== "string")
    throw fail(400, "请粘贴合集、收藏夹或 UP 主链接");
  const target = parseSubmission(input.link);
  if (target.kind === "video")
    return {
      items: [{ link: input.link.trim(), title: "" }],
      finished: true,
      page: 1,
    };
  const page = Number(input.page ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000)
    throw fail(400, "页码不正确");
  const result = await readers.source({
    kind: target.kind,
    input: target.input,
    page,
    after: typeof input.after === "string" ? input.after : undefined,
    signal,
  });
  if (!result.items)
    throw fail(502, result.message || "列表读取失败", result.code);
  return {
    items: result.items
      .filter((item) => item.bvid && !item.unavailable)
      .map((item) => ({ link: item.bvid!, title: item.title ?? "" })),
    finished: result.finished ?? true,
    page: result.page ?? page,
    after: result.nextSourceCursor,
  };
}
