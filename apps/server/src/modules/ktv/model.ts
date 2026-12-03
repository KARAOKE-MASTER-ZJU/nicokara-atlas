// 提交到外部点歌平台的单首歌曲结构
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
}

// 单首点歌请求入参
export interface AddInput {
  roomId: string;
  uuid: string;
  requestId: string;
  song: PlatformSong;
  // 旧版客户端用于派生确定性条目 ID 的归属凭证
  ownerToken?: string;
  // 允许在 B 站资源暂时无法核验时继续点歌
  allowUnverified?: boolean;
  // 跳过发单前的 B 站资源可用性校验
  skipResourceCheck?: boolean;
}

// 带业务错误码的 KTV 异常类型
export interface KtvFailure extends Error {
  code?: string;
}

// 批量点歌因资源校验失败暂停时等待用户确认的上下文
export interface ResourceConfirmation {
  index: number;
  code: string;
  message: string;
}

// 批量点歌中单首歌曲的执行结果
export interface BatchResult {
  index: number;
  songId: string;
  success: boolean;
  message?: string;
  code?: string | null;
}

// ktv_batches 表记录结构
export interface BatchRow {
  id: string;
  items: AddInput[];
  status: "queued" | "running" | "completed" | "awaiting_confirmation";
  completed: number;
  succeeded: number;
  failed: number;
  // 旧版批次记录当前曲目重试次数的兼容字段
  attempts: number;
  results: BatchResult[];
  // 按曲目下标记录的发送尝试次数，用于控制 KTV_UNCERTAIN 重试上限
  item_attempts: Record<number, number>;
  resource_error: ResourceConfirmation | null;
}

// 标准 UUID 格式校验正则
export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 构造带 HTTP 状态码与业务错误码的 KTV 异常对象
export const ktvFailure = (message: string, status = 400, code?: string) =>
  Object.assign(new Error(message), { status, code });
