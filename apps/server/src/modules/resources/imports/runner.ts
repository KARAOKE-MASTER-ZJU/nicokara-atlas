import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import { createHash } from "node:crypto";
import type { DetailedVideo, SourceInput, SourceItem } from "@atlas/bilibili";
import { abortableSleep, parseImportSource } from "@atlas/bilibili";
import type {
  ImportCursor,
  ImportJob,
  JobFailure,
} from "@/modules/resources/queue/model.js";
import { readImportRequest } from "./lookup.js";
import { importItem, prepareSourceParts } from "./source.js";
import { importManualItem } from "./manual.js";
import type { PreparedSource } from "./source.js";
import { monitorRunningJob } from "@/modules/resources/queue/monitor.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as importRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 为非单视频来源生成规范化的唯一来源键，用于增量导入指纹表索引
 * @param source 导入来源对象
 * @returns 由来源类型与规范解析结果组成的来源键
 */
export function importSourceKey(source: SourceInput) {
  return (
    source.kind +
    ":" +
    JSON.stringify(parseImportSource(source.kind, source.input))
  );
}

/**
 * 计算来源列表项的 SHA-256 指纹，用于判断同一投稿自上次导入后是否发生变化
 * @param item 来源分页返回的单个条目摘要
 * @returns 十六进制指纹哈希字符串
 */
export function importItemFingerprint(item: SourceItem) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        item.bvid,
        item.title || "",
        item.sourceSignature || "",
        !!item.unavailable,
      ]),
    )
    .digest("hex");
}

/**
 * 循环推进导入任务逐页逐项执行，期间监听暂停/取消信号并在出错时落库失败状态
 * @param pool 数据库连接池
 * @param initial 刚认领到的导入任务快照
 * @param options 可选的时钟、等待函数与上游读取函数（便于测试注入）
 */
export async function runImportJob(
  pool: Pool,
  initial: ImportJob,
  {
    now = Date.now,
    wait = abortableSleep,
    read = readImportRequest,
  }: ImportRunOptions = {},
) {
  let job = initial;
  while (job.status === "running") {
    // 每轮推进前挂上状态监控，收到暂停或取消时立即中止上游请求
    const monitor = await monitorRunningJob(pool, job.id);
    try {
      if (
        monitor.signal.aborted ||
        !(await advanceImport(pool, job, monitor.signal, read, wait))
      )
        return;
    } catch (cause) {
      // 暂停/取消触发的中止直接退出；其余异常记录失败并视可重试性自动暂停或终止
      if (!monitor.signal.aborted)
        await recordImportFailure(pool, job.id, cause as JobFailure, now);
      return;
    } finally {
      monitor.stop();
    }
    job = (await queueRepository.readJob(pool, [job.id])).rows[0] as ImportJob;
  }
}

// 导入执行器可注入的运行时依赖选项
interface ImportRunOptions {
  now?: () => number;
  wait?: typeof abortableSleep;
  read?: typeof readImportRequest;
}

// 已加载条目列表的导入页游标结构
type ImportPage = ImportCursor & {
  page: number;
  position: number;
  items: SourceItem[];
};

/**
 * 从任务游标恢复当前页清单；若尚未拉取本页则按来源类型生成或请求来源分页并落库
 * @param pool 数据库连接池
 * @param job 当前导入任务
 * @param signal 用于响应暂停/取消的中止信号
 * @param read 上游来源读取函数
 * @param wait 可中止的等待函数
 * @returns 包含条目清单的当前页游标对象
 */
async function loadPage(
  pool: Pool,
  job: ImportJob,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
): Promise<ImportPage> {
  const cursor = { page: 1, position: 0, ...job.cursor };
  // 断点续跑时若当前页条目已持久化在游标中，直接复用而不再重复拉取上游分页
  if (cursor.items) return { ...cursor, items: cursor.items };
  let page: ImportPage;
  let total = job.total;
  if (job.source.kind === "manual") {
    // 手动导入直接把用户提交的链接列表作为单页清单
    page = {
      ...cursor,
      items: job.source.urls.map((url) => ({ url })),
      finished: true,
    };
  } else if (job.source.kind === "video") {
    // 单视频导入构造成只有一条记录的终页清单
    page = {
      ...cursor,
      items: [{ url: parseImportSource("video", job.source.input).url }],
      finished: true,
    };
  } else {
    // UP 主、合集、收藏夹等分页来源向上游拉取当前页，并同步估算或更新总条目数
    const result = await read(
      {
        type: "source",
        input: {
          kind: job.source.kind,
          input: job.source.input,
          page: cursor.page,
          after: cursor.sourceCursor || undefined,
        },
      },
      signal,
      { wait },
    );
    if (!Array.isArray(result.items) || typeof result.finished !== "boolean")
      throw Error("来源分页结果不完整");
    page = {
      ...cursor,
      items: result.items,
      finished: result.finished,
      position: 0,
      nextSourceCursor: result.nextSourceCursor,
    };
    total =
      result.total ??
      (result.finished ? Number(job.completed) + result.items.length : null);
  }
  await importRepository.setPage(pool, [job.id, JSON.stringify(page), total]);
  return page;
}

// 单条导入项在加锁落库前准备好的状态载荷
interface ImportItemState {
  sourceKey: string | null;
  fingerprint: string | null;
  skipped: boolean;
  video?: DetailedVideo;
  prepared?: PreparedSource;
}

/**
 * 核对增量指纹、拉取单视频详情并在加写锁前预判来源分 P 归属
 * @param pool 数据库连接池
 * @param job 当前导入任务
 * @param item 当前待处理的来源条目
 * @param signal 用于响应暂停/取消的中止信号
 * @param read 上游视频详情读取函数
 * @param wait 可中止的等待函数
 * @returns 包含跳过标记、视频详情与预判归属结果的状态对象
 */
async function loadItem(
  pool: Pool,
  job: ImportJob,
  item: SourceItem,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
): Promise<ImportItemState> {
  // 对非单视频来源按 (sourceKey, bvid) 查增量指纹；指纹未变或条目已不可用时直接跳过上游拉取
  const sourceKey =
    job.source.kind !== "video" && /^BV[0-9A-Za-z]{10}$/.test(item.bvid || "")
      ? importSourceKey(job.source as SourceInput)
      : null;
  const fingerprint = sourceKey ? importItemFingerprint(item) : null;
  const previous = sourceKey
    ? (await importRepository.readFingerprint(pool, [sourceKey, item.bvid]))
        .rows[0]
    : undefined;
  const skipped = !!sourceKey && previous?.fingerprint === fingerprint;
  if (skipped || item.unavailable) return { sourceKey, fingerprint, skipped };
  // 拉取视频完整元数据与分 P 列表
  const result = await read(
    {
      type: "collection",
      input: {
        url: item.url || `https://www.bilibili.com/video/${item.bvid}/`,
        bulk: true,
        manual: job.source.kind === "manual",
      },
    },
    signal,
    { wait },
  );
  if (result && !result.item?.parts?.length) throw Error("视频分P列表不完整");
  const video = result?.item;
  // 来源导入在无锁状态下预先计算分 P 归属并记录曲库版本号，减少写事务内持锁时间
  const prepared =
    video && job.source.kind !== "manual"
      ? await prepareSourceParts(pool, video)
      : undefined;
  return { sourceKey, fingerprint, skipped, video, prepared };
}

/**
 * 在同一短事务中提交当前条目的入库/核对结果、增量指纹与游标推进
 * @param pool 数据库连接池
 * @param job 当前导入任务
 * @param page 当前页游标对象
 * @param item 当前处理的来源条目
 * @param state 无锁阶段准备好的视频详情与预判归属状态
 */
async function commitItem(
  pool: Pool,
  job: ImportJob,
  page: ImportPage,
  item: SourceItem,
  state: ImportItemState,
) {
  await transaction(pool, async (client) => {
    // 严格遵守“先锁任务行、再锁曲库行”顺序：拉取视频期间若用户点了暂停或取消，则直接放弃写入
    const locked = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (locked?.status !== "running") return;
    let counts = { added: 0, pending: 0, filtered: 0 };
    if (state.video) {
      const row = await libraryRepository.requireLockedLibrary(
        client,
        state.prepared?.snapshot,
      );
      // 区分手动导入（直挂指定曲目/版本）与来源导入（按规则归属或入核对队列）
      counts =
        job.source.kind === "manual"
          ? await importManualItem(client, row, state.video, job, item.url!)
          : await importItem(
              client,
              row,
              state.video,
              job.id,
              job.actor,
              state.prepared,
            );
    }
    // 同步保存增量指纹或累加跳过数，并将页内游标前移一位
    if (state.sourceKey && !state.skipped)
      await importRepository.saveFingerprint(client, [
        state.sourceKey,
        item.bvid,
        state.fingerprint,
      ]);
    if (state.skipped) await importRepository.markSkipped(client, [job.id]);
    await importRepository.completeItem(client, [
      job.id,
      JSON.stringify({ ...page, position: page.position + 1 }),
      counts.added,
      counts.pending,
      counts.filtered,
    ]);
  });
}

/**
 * 推进导入任务一步：处理当前页下一条视频，或在当前页耗尽时翻页/结束任务
 * @param pool 数据库连接池
 * @param job 当前导入任务
 * @param signal 用于响应暂停/取消的中止信号
 * @param read 上游读取函数
 * @param wait 可中止的等待函数
 * @returns 任务仍需继续推进返回 true；已完成或被中断返回 false
 */
async function advanceImport(
  pool: Pool,
  job: ImportJob,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
) {
  const page = await loadPage(pool, job, signal, read, wait);
  if (page.position >= page.items.length) {
    // 当前页全部条目已处理：若是末页则完成任务，否则清空页清单并翻到下一页
    if (page.finished) {
      await importRepository.completeImport(pool, [job.id]);
      return false;
    }
    const cursor = {
      page: page.page + 1,
      position: 0,
      ...(page.nextSourceCursor ? { sourceCursor: page.nextSourceCursor } : {}),
    };
    await importRepository.setCursor(pool, [job.id, JSON.stringify(cursor)]);
  } else {
    const item = page.items[page.position];
    const started = await queueRepository.setRunningTitle(pool, [
      job.id,
      item.title || item.bvid || job.source.input,
    ]);
    if (!started.rows.length) return false;
    const state = await loadItem(pool, job, item, signal, read, wait);
    await commitItem(pool, job, page, item, state);
  }
  return true;
}

/**
 * 记录导入执行错误：来源不存在直接失败，其余错误停在当前位置暂停并按可重试性设置冷却恢复时间
 * @param pool 数据库连接池
 * @param id 导入任务 ID
 * @param error 捕获到的导入错误对象
 * @param now 获取当前毫秒时间戳的函数
 */
async function recordImportFailure(
  pool: Pool,
  id: string,
  error: JobFailure,
  now: () => number,
) {
  // 来源（如 UP 主空间、收藏夹或合集）已失效时直接终结任务，不再重试
  if (error.code === "SOURCE_NOT_FOUND") {
    await importRepository.failMissingSource(pool, [
      id,
      JSON.stringify([
        {
          message: error.message,
          code: error.code,
          upstreamCode: error.upstreamCode,
          retryable: false,
          attempts: error.attempts || 1,
        },
      ]),
    ]);
    return;
  }
  // 不可重试错误设为手动恢复（resume = null），可重试错误 10 分钟后自动唤醒续跑
  const resume =
    error.retryable === false ? null : new Date(now() + 600000).toISOString();
  await importRepository.pauseImport(pool, [
    id,
    resume,
    JSON.stringify([
      {
        message: error.message,
        attempts: error.attempts || 1,
        code: error.code,
        upstreamCode: error.upstreamCode,
        httpStatus: error.httpStatus,
        stage: error.stage,
        retryable: error.retryable,
      },
    ]),
  ]);
}
