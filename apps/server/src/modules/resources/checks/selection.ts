import type { DatabaseQuery } from "@/infra/db/database.js";
import type { LibraryVideo } from "@/modules/library/model.js";
import { resourceUnavailable } from "@/modules/library/availability.js";

/**
 * 判断曲库视频当前是否具备参与可用性检查的资格
 * @param video 曲库视频记录
 * @returns 具备检查资格时返回 true
 */
export function resourceCheckEligible(
  video: LibraryVideo | undefined,
): video is LibraryVideo {
  // 仅 UP 主可见（owner_only）的视频随时可能重新公开，因此即便当前标记为不可用仍继续参与检查
  return (
    !!video &&
    (!resourceUnavailable(video) ||
      video.resourceCheck?.reasonCode === "owner_only")
  );
}

/**
 * 从曲库中筛选出无需检查的失效视频 ID 集合，供检查窗口在发起上游请求前快速跳过
 * @param db 数据库查询对象
 * @returns 不符合检查资格的视频 ID 集合
 */
export async function readIneligibleVideoIds(
  db: DatabaseQuery,
): Promise<Set<string>> {
  const result = await db.query<{ video: LibraryVideo }>(
    "SELECT video FROM library_state CROSS JOIN LATERAL jsonb_array_elements(data->'videos') AS resources(video) WHERE library_state.id='main' AND (video->>'available'='false' OR video->'resourceCheck'->>'status'='unavailable' OR video->'tagIds' ? 'resource-unavailable')",
  );
  return new Set(
    result.rows
      .filter(({ video }) => !resourceCheckEligible(video))
      .map(({ video }) => video.id),
  );
}

/**
 * 从 B 站视频链接中提取用于分组检查的视频编号（BV/av）与分 P 页码
 * @param value 原始资源 URL
 * @returns 提取出的 `{ key, page }` 对象；非合法 B 站视频链接时返回 null
 */
export function checkIdentity(value: string) {
  try {
    const url = new URL(value);
    const id = url.pathname.match(
      /^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/,
    )?.[1];
    const part = url.searchParams.get("p") || "1";
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["www.bilibili.com", "bilibili.com"].includes(url.hostname) ||
      !id ||
      !/^[1-9]\d{0,4}$/.test(part)
    )
      return null;
    return { key: id, page: Number(part) };
  } catch {
    return null;
  }
}
