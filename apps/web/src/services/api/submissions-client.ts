import { apiRequest } from "./http.ts";

export interface SongCandidate {
  readonly id: string;
  readonly title: string;
  readonly artists: readonly string[];
}

export type PartResult =
  | {
      readonly bvid: string;
      readonly cid: number;
      readonly page: number;
      readonly status: "exists" | "rejected";
      readonly id: string;
      // 多 P 视频是「分 P 标题 – 视频标题」
      readonly title: string;
      readonly multipart: boolean;
    }
  | {
      // 资源已经入库但还没挂歌；挂哪首由用户在下一步决定
      readonly bvid: string;
      readonly cid: number;
      readonly page: number;
      readonly status: "created";
      readonly id: string;
      // 多 P 视频是「分 P 标题 – 视频标题」
      readonly title: string;
      readonly multipart: boolean;
      readonly updatedAt: string;
      // 程序建议的歌，一定在 candidates 里
      readonly suggestedSongId: string | null;
      readonly candidates: readonly SongCandidate[];
    }
  | {
      readonly link: string;
      readonly page?: number;
      readonly status: "failed";
      readonly message: string;
    };

/** 一次最多提交的视频数，与服务端一致 */
export const SUBMISSION_BATCH = 5;

export async function submitLinks(
  links: readonly string[],
  options: { songId?: string } = {},
) {
  return (
    (await apiRequest("/submissions", {
      body: { links, ...options, reviewed: true },
      timeout: 60000,
    })) as { results: PartResult[] }
  ).results;
}

export async function expandLink(link: string, page: number, after?: string) {
  return (await apiRequest("/submissions/expand", {
    body: { link, page, after },
    timeout: 30000,
  })) as {
    items: { link: string; title: string }[];
    finished: boolean;
    page: number;
    after?: string;
  };
}

export type ReportKind = "wrong_song" | "dead_link" | "wrong_vocal" | "other";
export const reportKinds: Record<ReportKind, string> = {
  wrong_song: "歌曲关联错误",
  dead_link: "链接失效",
  wrong_vocal: "人声标错",
  other: "其他",
};

export async function reportVideo(
  videoId: string,
  kind: ReportKind,
  note: string,
) {
  await apiRequest("/reports", { body: { videoId, kind, note } });
}

export interface OpenReport {
  readonly id: string;
  readonly videoId: string;
  readonly kind: ReportKind;
  readonly note: string;
  readonly createdAt: string;
}

/** 处理报错：已解决（改正了）或忽略（报错不成立），仅管理员 */
export async function resolveReports(
  videoIds: readonly string[],
  resolution: "resolved" | "ignored",
) {
  await apiRequest("/reports/resolve", { body: { videoIds, resolution } });
}

export async function readReports() {
  return (await apiRequest("/reports")) as OpenReport[];
}

export interface SearchHit {
  readonly bvid: string;
  readonly title: string;
  readonly author?: string;
}

/**
 * B 站关键词搜索（需要编辑权限，走服务端的限速与缓存）
 * @param quick 只搜两个常用后缀的第 1 页，几秒内返回；否则完整搜索，较慢
 */
export async function searchBilibili(keyword: string, quick = true) {
  const result = (await apiRequest(
    "/bilibili-search?" +
      new URLSearchParams({ keyword, ...(quick ? { quick: "1" } : {}) }),
    { timeout: quick ? 30000 : 180000 },
  )) as { success?: boolean; items?: SearchHit[]; message?: string };
  if (!result.success) throw new Error(result.message || "B 站搜索失败");
  return result.items ?? [];
}
