// 提交到点歌平台的单首歌曲结构
export interface PlatformSong {
  id: string;
  title: string;
  url: string;
  addedBy: string;
}

// 点歌平台返回的房间歌单快照
export interface RoomList {
  uuid: string;
  queued: PlatformSong[];
  sung: PlatformSong[];
  singing?: PlatformSong | null;
  // 房间最近一次变动的时间（毫秒）；平台没给时不判断房间是否闲置
  updatedAt?: number;
}

/**
 * 点歌目标平台（docs/redesign.md §9）。karalive 是第一个实现，以后接 bilikara 再加一个。
 * 约定：歌曲 id 由本站生成；同一 id 已在房间里（待唱、正在唱、已唱）的不会重复加入，
 * 所以网络中断后用同一批 id 重试是安全的。
 */
export interface KtvPlatform {
  /** 读取房间歌单；房间不存在抛 409 KTV_ROOM_CHANGED */
  readRoom(roomId: string): Promise<RoomList>;
  /**
   * 按顺序追加到待唱队尾（每次最多 SONGS_PER_REQUEST 首）。整批先校验，任一首不合法则整批不加入，
   * 抛 400 并带上出错的 index；结果不明（网络中断、响应不完整）抛 502 KTV_UNCERTAIN
   */
  addSongs(
    roomId: string,
    songs: readonly PlatformSong[],
  ): Promise<{ addedIds: string[]; skippedIds: string[] }>;
}

// 每次提交给平台的最多歌曲数（karalive 的上限）
export const SONGS_PER_REQUEST = 20;

// 单首点歌请求入参
export interface AddInput {
  roomId: string;
  uuid: string;
  song: PlatformSong;
  // 用户最近一次确认房间的时间（毫秒），见 client.ts 的 requireActive
  confirmedAt?: number;
  // 允许在 B 站资源暂时无法核验时继续点歌
  allowUnverified?: boolean;
  // 跳过发单前的 B 站资源可用性校验
  skipResourceCheck?: boolean;
}

// 带业务错误码的 KTV 异常类型
export interface KtvFailure extends Error {
  code?: string;
  index?: number;
}

// 标准 UUID 格式校验正则
export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 构造带 HTTP 状态码与业务错误码的 KTV 异常对象
export const ktvFailure = (
  message: string,
  status = 400,
  code?: string,
  index?: number,
) => Object.assign(new Error(message), { status, code, index });
