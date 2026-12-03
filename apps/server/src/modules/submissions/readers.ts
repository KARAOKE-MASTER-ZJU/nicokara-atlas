import { bilibili } from "@/infra/bilibili/runtime.js";
import type { SubmissionReaders } from "./service.js";

const upstreamFailure = (body: { message?: string; code?: string }) =>
  Object.assign(new Error(body.message || "B 站请求失败，请稍后重试"), {
    status: 502,
    code: body.code,
  });

/** 线上使用的 B 站读取：走共享限速与缓存 */
export const bilibiliReaders: SubmissionReaders = {
  async video(id, signal) {
    const result = await bilibili.readCollection({
      url: "https://www.bilibili.com/video/" + id + "/",
      bulk: true,
      manual: true,
      signal,
    });
    if (result.status !== 200 || !result.body.item)
      throw upstreamFailure(result.body);
    return result.body.item;
  },
  async source({ kind, input, page, after, signal }) {
    const result = await bilibili.readSourcePage({
      kind,
      input,
      page,
      after,
      signal,
    });
    if (result.status !== 200) throw upstreamFailure(result.body);
    return result.body;
  },
};
