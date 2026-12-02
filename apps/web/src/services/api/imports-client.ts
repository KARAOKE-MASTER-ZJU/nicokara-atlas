import type {
  ResourceReview,
  ResourceReviews,
  ReviewChoice,
} from "../../domain/imports/resource-reviews.ts";
import { apiRequest, isRecord } from "./http.ts";

function row(value: unknown): ResourceReview {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !isRecord(value.payload) ||
    !isRecord(value.payload.item) ||
    !isRecord(value.payload.part)
  )
    throw new Error("待核对资源格式不正确");
  const { item, part, reason } = value.payload;
  if (typeof item.title !== "string" || typeof item.bvid !== "string")
    throw new Error("待核对视频格式不正确");
  const page = Number(part.page);
  return {
    id: value.id,
    item: {
      title: item.title,
      bvid: item.bvid,
      author: typeof item.author === "string" ? item.author : "",
    },
    part: {
      page: Number.isSafeInteger(page) && page > 0 ? page : 1,
      part: typeof part.part === "string" ? part.part : undefined,
      duration:
        typeof part.duration === "string" || typeof part.duration === "number"
          ? part.duration
          : undefined,
    },
    reason: typeof reason === "string" ? reason : "",
  };
}

export async function readResourceReviews(
  page: number,
): Promise<ResourceReviews> {
  const result = await apiRequest("/import-reviews?page=" + page, {
    cache: "no-store",
  });
  if (
    !isRecord(result) ||
    !Array.isArray(result.items) ||
    typeof result.total !== "number" ||
    !Number.isSafeInteger(result.total) ||
    result.total < 0
  )
    throw new Error("待核对列表格式不正确");
  return { items: result.items.map(row), total: result.total };
}

export async function resolveResourceReview(id: string, choice: ReviewChoice) {
  const input =
    choice.action === "match" && choice.targets.length === 1
      ? { id, action: "match", ...choice.targets[0] }
      : { id, ...choice };
  const result = await apiRequest("/import-reviews", { body: input });
  if (
    !isRecord(result) ||
    (result.status !== "resolved" && result.status !== "ignored") ||
    typeof result.added !== "number"
  )
    throw new Error("待核对处理结果格式不正确");
  return { status: result.status, added: result.added };
}
