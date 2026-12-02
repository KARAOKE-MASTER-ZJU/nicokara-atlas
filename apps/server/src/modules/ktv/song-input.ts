import { createHash } from "node:crypto";
import { normalizeKtvTitle } from "@atlas/shared/rules/ktv-title";
import { ktvFailure, uuidPattern } from "./model.js";
import type { AddInput } from "./model.js";

export function requireRoomId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,20}$/.test(value))
    throw ktvFailure("请输入有效的房间号");
}

// Pending requests from older clients used an ownership token to derive the entry
// ID. Reusing that ID lets a recovered submission find the song already in the room.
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
