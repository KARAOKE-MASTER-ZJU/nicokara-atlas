import { normalizeKtvTitle } from "@atlas/shared/rules/ktv-title";
import { ktvFailure, uuidPattern } from "./model.js";
import type { AddInput, PlatformSong } from "./model.js";
import { SONGS_PER_REQUEST } from "./model.js";

/**
 * 校验房间号格式（1 到 20 位字母、数字、下划线或短横线），非法时抛出 400
 * @param value 待校验的房间号
 */
export function requireRoomId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,20}$/.test(value))
    throw ktvFailure("请输入有效的房间号");
}

/**
 * 校验并规范化 B 站视频链接，剔除多余参数仅保留路径与合法分 P 参数
 * @param value 原始视频链接
 * @returns 规范化后的 HTTPS 视频链接
 */
function normalizeVideoUrl(value: string) {
  let link: URL;
  try {
    link = new URL(value);
  } catch {
    throw ktvFailure("请选择有效的 B 站视频");
  }
  if (
    link.protocol !== "https:" ||
    !["www.bilibili.com", "bilibili.com"].includes(link.hostname) ||
    link.username ||
    link.password ||
    link.port ||
    !/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.test(link.pathname)
  ) {
    throw ktvFailure("目前仅支持 B 站视频资源");
  }
  const page = link.searchParams.get("p");
  if (page !== null && !/^[1-9]\d{0,4}$/.test(page))
    throw ktvFailure("视频分 P 无效");
  const normalized = new URL(link.origin + link.pathname);
  if (page) normalized.searchParams.set("p", page);
  return normalized.href;
}

/** 校验房间号与房间 UUID */
export function requireRoom(roomId: unknown, uuid: unknown) {
  if (typeof uuid !== "string" || !uuidPattern.test(uuid))
    throw ktvFailure("点歌信息不完整，请重新连接");
  requireRoomId(roomId);
  return { roomId, uuid };
}

/** 用户最近一次确认房间的时间；没带或不是数字时当作没确认过 */
const confirmedTime = (value: unknown) =>
  typeof value === "number" ? value : undefined;

/**
 * 校验并规整一首歌：歌曲 id 由网页生成（重试时沿用，平台据此去重），
 * 标题去掉卡拉 OK 标记，链接只保留 B 站视频路径与分 P
 */
export function prepareSongFields(value: unknown): PlatformSong {
  const song = (value ?? {}) as Partial<PlatformSong>;
  if (!uuidPattern.test(song.id || ""))
    throw ktvFailure("点歌信息不完整，请重新连接");
  if (
    typeof song.addedBy !== "string" ||
    !song.addedBy.trim() ||
    song.addedBy.trim().length > 20 ||
    /[\u0000-\u001f\u007f]/.test(song.addedBy)
  )
    throw ktvFailure("请设置 1 到 20 个字符的点歌用户名");
  if (
    typeof song.title !== "string" ||
    !song.title.trim() ||
    song.title.length > 100
  )
    throw ktvFailure("歌曲标题应为 1 到 100 个字符");
  if (typeof song.url !== "string") throw ktvFailure("请选择有效的 B 站视频");
  const url = normalizeVideoUrl(song.url);
  const title = normalizeKtvTitle(song.title);
  if (!title) throw ktvFailure("解析后歌曲名为空，请选择有歌曲名称的资源");
  return { id: song.id!, title, url, addedBy: song.addedBy.trim() };
}

/** 单首点歌的请求 */
export function prepareSong(value: unknown): AddInput {
  const input = (value ?? {}) as Partial<AddInput>;
  return {
    ...requireRoom(input.roomId, input.uuid),
    song: prepareSongFields(input.song),
    confirmedAt: confirmedTime(input.confirmedAt),
    allowUnverified: input.allowUnverified === true,
    skipResourceCheck: input.skipResourceCheck === true,
  };
}

/**
 * 批量点歌的请求：同一房间、1–20 首、歌曲 id 不重复。
 * 某一首不合法时整批不提交，错误带上它的 index
 */
export function prepareSongs(value: unknown) {
  const input = (value ?? {}) as {
    roomId?: unknown;
    uuid?: unknown;
    songs?: unknown;
    confirmedAt?: unknown;
  };
  const room = requireRoom(input.roomId, input.uuid);
  if (
    !Array.isArray(input.songs) ||
    !input.songs.length ||
    input.songs.length > SONGS_PER_REQUEST
  )
    throw ktvFailure(`每次提交 1 到 ${SONGS_PER_REQUEST} 首歌曲`);
  const seen = new Set<string>();
  const songs = input.songs.map((item: unknown, index) => {
    try {
      const song = prepareSongFields(item);
      if (seen.has(song.id)) throw ktvFailure("同一首歌重复提交");
      seen.add(song.id);
      return song;
    } catch (error) {
      throw Object.assign(error as Error, { index, code: "KTV_SONG_REJECTED" });
    }
  });
  return { ...room, songs, confirmedAt: confirmedTime(input.confirmedAt) };
}
