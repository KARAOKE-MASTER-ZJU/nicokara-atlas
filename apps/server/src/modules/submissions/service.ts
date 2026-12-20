import type { Pool } from "pg";
import { isBilibiliRejection } from "@atlas/bilibili";
import type {
  BilibiliClient,
  DetailedVideo,
  SourceResult,
} from "@atlas/bilibili";
import type { CatalogChange } from "@atlas/shared/rules/catalog";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import {
  catalogTransaction,
  rememberUploader,
} from "@/modules/catalog/repository.js";
import { recordSubmission } from "@/modules/status/runs.js";
import { requireKeyAction } from "@/modules/keys/permissions.js";
import {
  checkId,
  fail,
  isRecord,
  newId,
  requireEditor,
} from "@/modules/catalog/model.js";
import { candidateLookup } from "@atlas/shared/rules/song-candidates";
import { karaokeDoubts } from "@atlas/shared/rules/karaoke";
import { inferVocal } from "@atlas/shared/rules/vocal-rules";
import { matchSong, partText, suggestSongs } from "./match.js";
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

/** 视频是否还在：ok 带现有分 P；gone 为确定失效；unknown 为这次没能确认；limited 留到下一轮 */
export type Availability =
  | {
      readonly status: "ok";
      readonly pages: readonly {
        readonly cid: number;
        readonly page: number;
      }[];
    }
  | { readonly status: "gone"; readonly reason: string }
  | { readonly status: "unknown" }
  | { readonly status: "limited" };
export type AvailabilityReader = (
  bvid: string,
  signal?: AbortSignal,
) => Promise<Availability>;

/** 合集一次读全（含每个视频的完整分 P）；读不全时不给 items，调用方退回逐页读列表 */
export type CollectionReader = (query: {
  input: string;
  anchor?: string;
  signal?: AbortSignal;
}) => Promise<SourceResult & { anchor?: string }>;

export interface SubmissionReaders {
  readonly video: VideoReader;
  readonly source: SourceReader;
  readonly sourceTitle?: BilibiliClient["readSourceTitle"];
  readonly availability: AvailabilityReader;
  readonly collection?: CollectionReader;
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
      readonly multipart?: boolean;
      // 手动添加时供下一步选择，songId 只表示实际已写入的关联。
      readonly suggestedSongId?: string | null;
      readonly updatedAt?: string;
      readonly candidates?: ReadonlyArray<
        Pick<SongIdentity, "id" | "title" | "artists">
      >;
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
 * - reviewed 为 true 时先不挂歌，返回候选供确认；省略或传 false 时走机器匹配和卡拉 OK 预审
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
  requireKeyAction(actor, "submitVideos");
  if (!isRecord(input) || !Array.isArray(input.links) || !input.links.length)
    throw fail(400, "请粘贴要收录的视频链接");
  if (input.links.length > MAX_LINKS)
    throw fail(400, `一次最多提交 ${MAX_LINKS} 个视频`);
  const { reviewed = false } = input;
  if (typeof reviewed !== "boolean") throw fail(400, "reviewed 必须是布尔值");
  if (reviewed) requireKeyAction(actor, "reviewVideos");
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

  const { results, reviewing } = await collectVideos(pool, targets, {
    actor,
    readers,
    status: reviewed ? "reviewed" : "unreviewed",
    songId,
    source: "submission",
    signal,
  });
  signal?.throwIfAborted();
  await recordSubmission(pool, actor, results, reviewing);
  return { results };
}

type ExistingPart = {
  cid: string;
  page: number;
  id: string;
  available: boolean;
  duration_sec: number | null;
  song_id: string | null;
  status: string;
  updated_at: string;
};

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
    stopOnRejection = false,
    syncParts,
    songId = null,
    source,
    signal,
  }: {
    actor: Actor;
    readers: SubmissionReaders;
    status?: "reviewed" | "unreviewed";
    stopOnRejection?: boolean;
    /** 订阅扫描拿到完整目录时，按 cid 校正已有分 P 的序号和可用性。 */
    syncParts?: (
      rows: readonly ExistingPart[],
      parts: DetailedVideo["parts"],
    ) => Promise<void>;
    songId?: string | null;
    source: string;
    signal?: AbortSignal;
  },
): Promise<{ results: PartResult[]; reviewing: number; rejection?: Error }> {
  const songs = (
    await pool.query<SongIdentity>(
      "SELECT id,title,artists,aliases FROM songs WHERE status<>'excluded' ORDER BY created_at,id",
    )
  ).rows;
  const candidatesFor = candidateLookup(songs);
  const targetSong = songs.find((song) => song.id === songId) ?? null;
  if (songId && !targetSong) throw fail(400, "歌曲不存在", "SONG_MISSING");

  const results: PartResult[] = [];
  let reviewing = 0;
  for (const target of targets) {
    // 中止时仍返回前面已经提交的分 P，供扫描记录统计。
    if (signal?.aborted) break;
    let video: DetailedVideo;
    try {
      video = await readers.video(target.id, signal);
    } catch (error) {
      if (signal?.aborted) break;
      if (stopOnRejection && isBilibiliRejection(error))
        return { results, reviewing, rejection: error };
      results.push({
        link: target.line,
        status: "failed",
        message: (error as Error).message || "视频详情读取失败",
      });
      continue;
    }
    if (signal?.aborted) break;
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
    const { rows } = await pool.query<ExistingPart>(
      "SELECT cid,page,id,available,duration_sec,song_id,status,to_json(updated_at)#>>'{}' AS updated_at FROM videos WHERE bvid=$1",
      [video.bvid],
    );
    if (syncParts && rows.length) await syncParts(rows, video.parts);
    const existing = new Map(rows.map((row) => [Number(row.cid), row]));
    const changes: CatalogChange[] = [];
    // 需要写库的结果在整批提交成功后才返回。
    const written: Exclude<PartResult, { status: "failed" }>[] = [];
    const manual = status === "reviewed";
    const multipart = video.parts.length > 1;
    const preferTarget = target.page !== null || !multipart;
    for (const part of parts) {
      const page = Number(part.page);
      const cid = Number(part.cid);
      const partTitle = String(part.part ?? "");
      const text = partText(video.title, partTitle, video.parts.length);
      const displayTitle =
        multipart && partTitle && partTitle !== video.title
          ? partTitle + " – " + video.title
          : video.title;
      const partInfo = {
        bvid: video.bvid,
        cid,
        page,
        ...(manual ? { title: displayTitle, multipart } : { title: text }),
      };
      const durationSec = Number(part.duration) || null;
      const known = existing.get(cid);
      const approve = manual && known?.status === "pending";
      if (known && !approve) {
        const result: PartResult = {
          ...partInfo,
          status: known.status === "rejected" ? "rejected" : "exists",
          id: known.id,
          songId: known.song_id,
        };
        // 订阅扫描已按 cid 校正位置；同一 cid 的时长若变动，也要更新下次比对的依据。
        const moved = !syncParts && known.page !== page;
        const durationChanged =
          syncParts &&
          durationSec !== null &&
          durationSec !== known.duration_sec;
        if (moved || durationChanged) {
          changes.push({
            type: "video.update",
            id: known.id,
            data: moved ? { page } : { durationSec },
          });
          written.push(result);
        } else results.push(result);
        continue;
      }
      const suggested =
        (preferTarget ? targetSong : null) ?? matchSong(songs, text);
      const linkedSongId = manual ? null : (suggested?.id ?? null);
      const suggestion = manual
        ? suggestSongs(
            candidatesFor(video.title, partTitle),
            suggested,
            targetSong,
          )
        : {};
      if (known) {
        // 待入库资源可能有机器挂上的歌。人工添加先通过，关联另行确认。
        changes.push({
          type: "video.update",
          id: known.id,
          expected: known.updated_at,
          data: { page, status: "reviewed", songId: null },
        });
        written.push({
          ...partInfo,
          status: "created",
          id: known.id,
          songId: null,
          ...suggestion,
        });
        continue;
      }
      const id = newId("v");
      const sourceTags = (video.tags ?? []).slice(0, 50);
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
          songId: linkedSongId,
          // 人声：多 P 看分 P 标题，单 P 看视频标题（单 P 的分 P 名常是文件名）
          vocal: inferVocal(
            video.title,
            video.parts.length > 1 ? partTitle : "",
          ),
          source,
          sourceTags,
          season: video.season ?? null,
        },
      });
      written.push({
        ...partInfo,
        status: "created",
        id,
        songId: linkedSongId,
        ...suggestion,
      });
    }
    if (signal?.aborted) break;
    if (!changes.length) continue;
    try {
      // 刚读过视频详情，等于检查过一次可用性，失效检查不必马上再查
      const createdIds = written.flatMap((item) =>
        item.status === "created" ? [item.id] : [],
      );
      const saved = await catalogTransaction(pool, async (client) => {
        signal?.throwIfAborted();
        const result = await applyChanges(client, changes, actor, {
          collected: true,
        });
        if (createdIds.length)
          await client.query(
            "UPDATE videos SET checked_at=now() WHERE id=ANY($1)",
            [createdIds],
          );
        signal?.throwIfAborted();
        return result;
      });
      // 新获取中只有待入库的分 P 不算新收录。手动直接通过的也计入，后续审核不改变历史计数。
      const pending = changes.filter(
        (change) =>
          change.type === "video.create" && change.data.status === "pending",
      ).length;
      reviewing += createdIds.length - pending;
      const stamps = new Map(
        saved.records.map((row) => [row.id, row.updatedAt]),
      );
      for (const item of written) {
        const stamp =
          item.status === "created" && manual ? stamps.get(item.id) : null;
        results.push(stamp ? { ...item, updatedAt: stamp } : item);
      }
    } catch (error) {
      if (signal?.aborted) break;
      results.push({
        link: target.line,
        status: "failed",
        message: (error as Error).message,
      });
    }
  }
  return { results, reviewing };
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
  requireKeyAction(actor, "submitVideos");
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
