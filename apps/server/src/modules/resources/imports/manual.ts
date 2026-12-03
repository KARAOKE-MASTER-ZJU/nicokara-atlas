import type { LibraryData, LibraryRow } from "@/modules/library/model.js";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { acceptTaskSubmission } from "@/infra/jobs/submission.js";
import { parseImportSource } from "@atlas/bilibili";
import type { DetailedVideo } from "@atlas/bilibili";
import type {
  ImportJob,
  ManualSource,
} from "@/modules/resources/queue/model.js";
import { appendImportPart } from "./parts.js";
import { saveImportedLibrary } from "./library-write.js";
import { enqueueImport } from "./enqueue.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 校验手动导入请求中的歌曲、演唱版本与视频链接，幂等创建手动导入任务
 * @param pool 数据库连接池
 * @param value 请求体，包含 trackId、可选 versionId 与 urls 数组
 * @param actor 提交操作的用户身份
 * @param requestId 可选的幂等请求标识
 * @returns 创建或复用的导入任务记录
 */
export async function createManualImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
  requestId?: unknown,
) {
  const input = value as {
    trackId: string;
    versionId?: string | null;
    urls: unknown[];
  };
  if (
    !input ||
    typeof input.trackId !== "string" ||
    (input.versionId != null && typeof input.versionId !== "string") ||
    !Array.isArray(input.urls) ||
    !input.urls.length ||
    input.urls.length > 50
  )
    throw Object.assign(Error("请选择一首歌曲并输入 1 至 50 个视频链接"), {
      status: 400,
    });
  // 规范化并去重视频链接，保留可选的 ?p= 分 P 参数
  const intent = {
    trackId: input.trackId,
    versionId: input.versionId || null,
    urls: [...new Set(input.urls.map(manualVideoUrl))],
  };
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "manual", intent },
    async (client) => {
      // 加队列提交锁，确认目标歌曲和原唱有效后再入队
      await queueRepository.lockSubmissions(client);
      const data = await libraryRepository.readLibraryData(client);
      const source = manualSource(
        data,
        intent.trackId,
        intent.versionId,
        intent.urls,
      );
      return enqueueImport(client, source, source.urls.length, actor);
    },
    async (client, id) => (await queueRepository.readJob(client, [id])).rows[0],
  );
}

/**
 * 将手动导入的单个视频直接挂载到用户指定的歌曲与演唱版本
 * @param client 事务内的数据库连接
 * @param row 已加锁的曲库原始行
 * @param item 完整 B 站视频元数据
 * @param job 当前手动导入任务
 * @param sourceUrl 当前处理的原始规范链接（可能带 ?p= 页码）
 * @returns 新增条数（手动导入不产生待核对或过滤项）
 */
export async function importManualItem(
  client: PoolClient,
  row: LibraryRow,
  item: DetailedVideo,
  job: ImportJob,
  sourceUrl: string,
) {
  if (item.metadataComplete === false || !item.parts?.length)
    throw Error("视频分P目录不完整，请重试");
  const data = structuredClone(row.data);
  const source = job.source as ManualSource;
  // 再次核对目标歌曲与原唱是否仍在曲库中；已被删除或变更时标为不可重试错误
  const track = data.tracks.find((t) => t.id === source.trackId);
  if (!track)
    throw Object.assign(Error("目标歌曲已删除，请重新选择歌曲"), {
      retryable: false,
    });
  const versions = data!.versions.filter((v) => v.trackId === track.id);
  if (
    (source.versionId && !versions.some((v) => v.id === source.versionId)) ||
    (!source.versionId && versions.length > 1)
  )
    throw Object.assign(Error("目标原唱已变化，请重新选择"), {
      retryable: false,
    });
  // 链接指定了 ?p= 时只导入该分 P，否则将该投稿下的所有分 P 逐一挂载
  const selected = new URL(sourceUrl).searchParams.get("p");
  const parts = selected
    ? item.parts.filter((p) => Number(p.page) === Number(selected))
    : item.parts;
  if (!parts.length)
    throw Object.assign(Error("指定的视频分P不存在，请检查链接"), {
      retryable: false,
    });
  let added = 0;
  for (const part of parts)
    added += appendImportPart(data, item, part, track.id, source.versionId, {
      manual: true,
    });
  if (added) await saveImportedLibrary(client, row, data, job.actor, job.id);
  return { added, pending: 0, filtered: 0 };
}

/**
 * 校验并规范化单条手动视频链接，合法时保留页码查询参数
 * @param value 原始视频链接输入
 * @returns 规范化后的 B 站视频链接
 */
function manualVideoUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000)
    throw Object.assign(Error("视频链接无效"), { status: 400 });
  try {
    const canonical = parseImportSource("video", value).url;
    const page = new URL(value).searchParams.get("p");
    if (page !== null && !/^[1-9]\d{0,4}$/.test(page))
      throw Error("分 P 编号无效");
    return canonical + (page ? "?p=" + page : "");
  } catch (error) {
    throw Object.assign(error as Error, { status: 400 });
  }
}

/**
 * 校验目标歌曲与演唱版本并组装手动导入来源对象
 * @param data 当前曲库数据
 * @param trackId 目标歌曲 ID
 * @param selectedVersion 用户显式选择的演唱版本 ID
 * @param urls 规范化后的视频链接列表
 * @returns 手动导入来源描述对象
 */
function manualSource(
  data: LibraryData | undefined,
  trackId: string,
  selectedVersion: string | null,
  urls: string[],
): ManualSource {
  const track = data?.tracks.find((track) => track.id === trackId);
  if (!data || !track)
    throw Object.assign(Error("目标歌曲已删除，请刷新后重试"), { status: 409 });
  const versions = data.versions.filter(
    (version) => version.trackId === trackId,
  );
  // 歌曲仅有单一原唱时自动补全 versionId；有多个原唱时必须明确指定
  const versionId =
    selectedVersion || (versions.length === 1 ? versions[0].id : null);
  if (
    versionId
      ? !versions.some((version) => version.id === versionId)
      : versions.length > 1
  )
    throw Object.assign(Error("请选择这首歌曲的原唱"), { status: 400 });
  return { kind: "manual", input: track.title, trackId, versionId, urls };
}
