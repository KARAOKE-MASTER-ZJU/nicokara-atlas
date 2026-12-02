import { normalizeKtvTitle } from "@atlas/shared/rules/ktv-title";
import { createKtvResourceVerifier } from "./resource-verifier.js";
import { createHash } from "node:crypto";
import type { AddInput, KtvFailure, PlatformSong, RoomList } from "./model.js";
const PLATFORM = "https://ktv.starfreedomx.top";
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (message: string, status = 400, code?: string) =>
  Object.assign(new Error(message), { status, code });
// Compatibility for unresolved submissions from the previous release only.
function ownedSongId(uuid: string, token: string, sourceId: string) {
  if (
    !uuidPattern.test(uuid || "") ||
    !uuidPattern.test(sourceId || "") ||
    !/^[0-9a-f]{64}$/.test(token || "")
  )
    throw failure("点歌归属凭证无效", 403);
  const hex = createHash("sha256")
    .update(JSON.stringify(["atlas-ktv-owner-v1", uuid, token, sourceId]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export function createKtvClient(
  fetcher = fetch,
  verifyResource = createKtvResourceVerifier(),
) {
  function roomId(value: unknown): asserts value is string {
    if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,20}$/.test(value))
      throw failure("请输入有效的房间号");
  }
  async function upstream<T>(
    path: string,
    options: RequestInit = {},
  ): Promise<T> {
    let response;
    try {
      response = await fetcher(PLATFORM + path, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw failure("点歌平台连接超时或中断", 502, "KTV_UNCERTAIN");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw failure("点歌平台响应不完整", 502, "KTV_UNCERTAIN");
    }
    if (response.status === 404)
      throw failure("房间不存在或已失效，请重新连接", 409, "KTV_ROOM_CHANGED");
    if (!response.ok) throw failure("点歌平台暂时不可用", 502, "KTV_UNCERTAIN");
    return data as T;
  }
  async function readRoom(id: unknown, expectedUuid?: unknown) {
    roomId(id);
    const data = await upstream<{
      list?: RoomList;
      msg?: string;
      hash?: string;
    }>("/api/songListInfo?roomId=" + encodeURIComponent(id));
    const list = data.list;
    if (
      !list ||
      !Array.isArray(list.queued) ||
      !Array.isArray(list.sung) ||
      !uuidPattern.test(list.uuid || "")
    )
      throw failure(data.msg || "房间数据不完整，请重新连接", 502);
    if (expectedUuid && list.uuid !== expectedUuid)
      throw failure("房间已更换，请重新连接", 409, "KTV_ROOM_CHANGED");
    return {
      roomId: id,
      uuid: list.uuid,
      queuedCount: list.queued.length,
      list,
      hash: data.hash,
    };
  }
  function prepare(value: unknown) {
    const input = value as AddInput;
    if (
      !input ||
      !uuidPattern.test(input.uuid || "") ||
      !uuidPattern.test(input.requestId || "") ||
      !uuidPattern.test(input.song?.id || "")
    )
      throw failure("点歌信息不完整，请重新连接");
    roomId(input.roomId);
    const song = { ...input.song };
    if (input.ownerToken !== undefined)
      song.id = ownedSongId(input.uuid, input.ownerToken, song.id);
    if (
      typeof song.addedBy !== "string" ||
      !song.addedBy.trim() ||
      song.addedBy.trim().length > 20 ||
      /[\u0000-\u001f\u007f]/.test(song.addedBy)
    )
      throw failure("请设置 1 到 20 个字符的点歌用户名");
    if (
      typeof song.title !== "string" ||
      !song.title.trim() ||
      song.title.length > 100
    )
      throw failure("歌曲标题应为 1 到 100 个字符");
    let link;
    try {
      link = new URL(song.url);
    } catch {
      throw failure("请选择有效的 B 站视频");
    }
    if (
      link.protocol !== "https:" ||
      !["www.bilibili.com", "bilibili.com"].includes(link.hostname) ||
      link.username ||
      link.password ||
      link.port ||
      !/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.test(link.pathname)
    )
      throw failure("目前仅支持 B 站视频资源");
    const page = link.searchParams.get("p");
    if (page !== null && !/^[1-9]\d{0,4}$/.test(page))
      throw failure("视频分 P 无效");
    const normalized = new URL(link.origin + link.pathname);
    if (page) normalized.searchParams.set("p", page);
    const title = normalizeKtvTitle(song.title);
    if (!title) throw failure("解析后歌曲名为空，请选择有歌曲名称的资源");
    const submitted = {
      id: song.id,
      title,
      url: normalized.href,
      addedBy: song.addedBy.trim(),
    };
    return { ...input, song: submitted, ownerToken: undefined };
  }
  async function add(value: unknown) {
    const input = prepare(value);
    const song = input.song,
      submitted = song,
      normalized = new URL(song.url);
    const room = await readRoom(input.roomId, input.uuid);
    const find = (list: RoomList) =>
      [...list.queued, ...list.sung, list.singing].find(
        (item) => item?.id === song.id,
      );
    const existing = find(room.list);
    if (existing) return { success: true, song: existing, roomId: room.roomId };
    if (input.skipResourceCheck !== true) {
      try {
        await verifyResource(normalized.href);
      } catch (error) {
        if (
          input.allowUnverified !== true ||
          (error as KtvFailure).code !== "KTV_RESOURCE_UNVERIFIED"
        )
          throw error;
      }
    }
    await readRoom(input.roomId, input.uuid);
    try {
      const result = await upstream<{
        success?: boolean;
        duplicated?: boolean;
        song?: PlatformSong;
        msg?: string;
      }>("/api/addSong?roomId=" + encodeURIComponent(input.roomId), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "request-id": input.requestId,
        },
        body: JSON.stringify({ song: submitted }),
      });
      if (result.success && result.song?.id === song.id)
        return { success: true, song: result.song, roomId: room.roomId };
      if (!result.duplicated)
        throw failure(result.msg || "点歌未成功，请重试", 502);
    } catch (error) {
      if ((error as KtvFailure).code !== "KTV_UNCERTAIN") throw error;
    }
    // A lost response or duplicate request is reconciled by entry ID, never by title.
    try {
      const latest = await readRoom(input.roomId, input.uuid);
      const found = find(latest.list);
      if (found) return { success: true, song: found, roomId: room.roomId };
    } catch (error) {
      if ((error as KtvFailure).code === "KTV_ROOM_CHANGED") throw error;
    }
    throw failure(
      "结果尚未确认，请点击重试确认；不会重复加入同一次点歌",
      502,
      "KTV_UNCERTAIN",
    );
  }
  return { readRoom, add, prepare };
}
export type KtvClient = ReturnType<typeof createKtvClient>;
