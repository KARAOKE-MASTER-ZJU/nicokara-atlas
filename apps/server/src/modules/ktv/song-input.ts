import { createHash } from "node:crypto";
import { normalizeKtvTitle } from "@atlas/shared/rules/ktv-title";
import { ktvFailure, uuidPattern } from "./model.js";
import type { AddInput } from "./model.js";

/**
 * 校验房间号格式（1 到 20 位字母、数字、下划线或短横线），非法时抛出 400
 * @param value 待校验的房间号
 */
export function requireRoomId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,20}$/.test(value))
    throw ktvFailure("请输入有效的房间号");
}

/**
 * 兼容旧版客户端归属令牌，按房间 UUID、令牌和源条目 ID 确定性派生点歌条目 UUID
 * @param uuid 房间 UUID
 * @param token 64 位十六进制归属令牌
 * @param sourceId 客户端原始条目 UUID
 * @returns 派生后的 UUID v4 格式条目 ID，供重试时识别房间内已存在的同一次点歌
 */
function ownedSongId(uuid: string, token: string, sourceId: string) {
  if (
    !uuidPattern.test(uuid || "") ||
    !uuidPattern.test(sourceId || "") ||
    !/^[0-9a-f]{64}$/.test(token || "")
  ) {
    throw ktvFailure("点歌归属凭证无效", 403);
  }
  const hex = createHash("sha256")
    .update(JSON.stringify(["atlas-ktv-owner-v1", uuid, token, sourceId]))
    .digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "4" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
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

/**
 * 校验并规整单首点歌请求入参，派生归属条目 ID 并规范化标题和视频链接
 * @param value 客户端提交的原始点歌参数
 * @returns 规整后的点歌入参对象（已剥离 ownerToken）
 */
export function prepareSong(value: unknown) {
  const input = value as AddInput;
  if (
    !input ||
    !uuidPattern.test(input.uuid || "") ||
    !uuidPattern.test(input.requestId || "") ||
    !uuidPattern.test(input.song?.id || "")
  ) {
    throw ktvFailure("点歌信息不完整，请重新连接");
  }
  requireRoomId(input.roomId);
  const song = input.song;
  // 旧客户端带 ownerToken 时复用派生 ID，确保故障恢复重试可命中房间里已有条目
  const id =
    input.ownerToken === undefined
      ? song.id
      : ownedSongId(input.uuid, input.ownerToken, song.id);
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
  const url = normalizeVideoUrl(song.url);
  const title = normalizeKtvTitle(song.title);
  if (!title) throw ktvFailure("解析后歌曲名为空，请选择有歌曲名称的资源");
  return {
    ...input,
    song: { id, title, url, addedBy: song.addedBy.trim() },
    ownerToken: undefined,
  };
}
