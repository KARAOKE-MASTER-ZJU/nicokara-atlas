import type { AddInput, PlatformSong, RoomList } from "./model.js";
import { ktvFailure, uuidPattern } from "./model.js";
import { requireRoomId } from "./song-input.js";

// 外部 KTV 点歌平台接口基准地址
const platformUrl = "https://ktv.starfreedomx.top";

// 点歌平台房间歌单查询响应结构
interface RoomResponse {
  list?: RoomList;
  msg?: string;
  hash?: string;
}

// 点歌平台提交单首歌曲的响应结构
interface SubmissionResponse {
  success?: boolean;
  duplicated?: boolean;
  song?: PlatformSong;
  msg?: string;
}

/**
 * 创建外部点歌平台 HTTP 适配器，封装房间查询与点歌提交请求
 * @param fetcher HTTP 请求函数
 * @returns 包含 readRoom 与 submitSong 方法的平台客户端
 */
export function createRoomPlatform(fetcher: typeof fetch) {
  /**
   * 向点歌平台发起带 15 秒超时且禁止重定向的 JSON 请求，并映射房间失效与回执不明错误
   * @param path 相对接口路径与查询串
   * @param options 可选 fetch 请求参数
   * @returns 解析后的响应 JSON 对象
   */
  async function request(
    path: string,
    options?: RequestInit,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetcher(platformUrl + path, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      // 网络中断或超时无法确认平台是否已收单，统一标记为 KTV_UNCERTAIN 供上层回查
      throw ktvFailure("点歌平台连接超时或中断", 502, "KTV_UNCERTAIN");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw ktvFailure("点歌平台响应不完整", 502, "KTV_UNCERTAIN");
    }
    if (response.status === 404)
      throw ktvFailure(
        "房间不存在或已失效，请重新连接",
        409,
        "KTV_ROOM_CHANGED",
      );
    if (!response.ok)
      throw ktvFailure("点歌平台暂时不可用", 502, "KTV_UNCERTAIN");
    return body;
  }

  /**
   * 查询指定房间的当前歌单，并在提供 expectedUuid 时核对房间身份是否已被更换
   * @param id 房间号
   * @param expectedUuid 期望的房间 UUID，不匹配时抛出 409 KTV_ROOM_CHANGED
   * @returns 房间信息、歌单列表及歌单哈希
   */
  async function readRoom(id: unknown, expectedUuid?: unknown) {
    requireRoomId(id);
    const data = (await request(
      "/api/songListInfo?roomId=" + encodeURIComponent(id),
    )) as RoomResponse;
    const list = data.list;
    if (
      !list ||
      !Array.isArray(list.queued) ||
      !Array.isArray(list.sung) ||
      !uuidPattern.test(list.uuid || "")
    ) {
      throw ktvFailure(data.msg || "房间数据不完整，请重新连接", 502);
    }
    if (expectedUuid && list.uuid !== expectedUuid)
      throw ktvFailure("房间已更换，请重新连接", 409, "KTV_ROOM_CHANGED");
    return {
      roomId: id,
      uuid: list.uuid,
      queuedCount: list.queued.length,
      list,
      hash: data.hash,
    };
  }

  /**
   * 携带幂等 request-id 向点歌平台提交单首歌曲
   * @param input 规整后的点歌入参
   * @returns 平台明确确认的歌曲条目；收到 duplicated 回执时返回 undefined 交由上层回查房间确认
   */
  async function submitSong({ roomId, requestId, song }: AddInput) {
    const response = (await request(
      "/api/addSong?roomId=" + encodeURIComponent(roomId),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "request-id": requestId,
        },
        body: JSON.stringify({ song }),
      },
    )) as SubmissionResponse;
    if (response.success && response.song?.id === song.id) return response.song;
    if (!response.duplicated)
      throw ktvFailure(response.msg || "点歌未成功，请重试", 502);
    // 平台返回 duplicated 仅说明请求重复，并未指明具体哪条记录入队，需由调用方回查房单确认
    return undefined;
  }

  return { readRoom, submitSong };
}
