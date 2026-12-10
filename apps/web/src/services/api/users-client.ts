import { apiRequest, isRecord } from "./http.ts";

export type UserFilter = "all" | "trusted" | "user" | "admin" | "disabled";
export type UserSort = "changes" | "excluded" | "oldest" | "newest";

// 用户管理页的一个账号（管理员才拿得到）
export interface ManagedUser {
  readonly id: string;
  readonly username: string;
  readonly createdAt: string;
  readonly role: "user" | "trusted" | "admin";
  readonly disabled: boolean;
  readonly mustChangePassword: boolean;
  readonly bilibiliMid: string | null;
  readonly bilibiliName: string | null;
  // 曾经绑过、现在不是当前绑定的 UID，去重并按最近解绑倒序
  readonly bilibiliHistoryMids: readonly string[];
  // 操作日志里的累计修改条数
  readonly changes: number;
  // 新建的歌、添加的资源，以及其中后来被排除的资源
  readonly songs: number;
  readonly videos: number;
  readonly excluded: number;
  // 近 24 小时被按账号限流过（服务重启后清零）
  readonly throttled: boolean;
}

export interface UserPage {
  readonly users: readonly ManagedUser[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly counts: Readonly<Record<UserFilter, number>>;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const optionalText = (value: unknown) =>
  typeof value === "string" && value ? value : null;

function user(value: unknown): ManagedUser {
  const item = isRecord(value) ? value : {};
  return {
    id: String(item.id ?? ""),
    username: String(item.username ?? ""),
    createdAt: String(item.createdAt ?? ""),
    role: item.role === "admin" || item.role === "trusted" ? item.role : "user",
    disabled: item.disabled === true,
    mustChangePassword: item.mustChangePassword === true,
    bilibiliMid: optionalText(item.bilibiliMid),
    bilibiliName: optionalText(item.bilibiliName),
    bilibiliHistoryMids: Array.isArray(item.bilibiliHistoryMids)
      ? item.bilibiliHistoryMids.filter(
          (entry): entry is string => typeof entry === "string" && !!entry,
        )
      : [],
    changes: count(item.changes),
    songs: count(item.songs),
    videos: count(item.videos),
    excluded: count(item.excluded),
    throttled: item.throttled === true,
  };
}

/** 一页账号：按用户名或 B 站 UID 找、按分级或停用筛选、排序 */
export async function listUsers(params: {
  q: string;
  filter: UserFilter;
  sort: UserSort;
  page: number;
}): Promise<UserPage> {
  const query = new URLSearchParams({
    q: params.q,
    filter: params.filter,
    sort: params.sort,
    page: String(params.page),
  });
  const value = await apiRequest("/admin/users?" + query);
  const body = isRecord(value) ? value : {};
  const counts = isRecord(body.counts) ? body.counts : {};
  return {
    users: Array.isArray(body.users) ? body.users.map(user) : [],
    total: count(body.total),
    page: count(body.page) || 1,
    pageSize: count(body.pageSize) || 20,
    counts: {
      all: count(counts.all),
      trusted: count(counts.trusted),
      user: count(counts.user),
      admin: count(counts.admin),
      disabled: count(counts.disabled),
    },
  };
}

/** 设为受信任或取消；停用与恢复见 status-client 的 setUserDisabled */
export const setUserTrusted = async (id: string, trusted: boolean) =>
  apiRequest("/admin/users/" + encodeURIComponent(id), {
    method: "PATCH",
    body: { role: trusted ? "trusted" : "user" },
  });
