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
  const intent = {
    trackId: input.trackId,
    versionId: input.versionId || null,
    urls: [...new Set(input.urls.map(manualVideoUrl))],
  };
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "manual", intent },
    async (client) => {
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

/** 把视频挂到用户指定的歌曲和演唱版本。链接带页码时只添加对应分 P，否则逐个添加。 */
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
