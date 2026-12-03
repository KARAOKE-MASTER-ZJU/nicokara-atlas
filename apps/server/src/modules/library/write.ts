import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import * as libraryChanges from "@atlas/shared/rules/library-changes";
import { transaction } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import { readArchived } from "./history.js";
import { validateLibrary } from "./model.js";
import type { LibraryData, LibraryRow } from "./model.js";
import * as repository from "./repository.js";
import {
  cleanupUnusedLibraryTags,
  enforceRecordingStatus,
  enforceReviewTags,
  enforceUploaderTags,
} from "./tags.js";

// 构造 409 曲库版本冲突错误对象，携带 LIBRARY_CONFLICT 错误码
export const conflict = () =>
  Object.assign(new Error("云端曲库已有更新，本机修改已保留"), {
    status: 409,
    code: "LIBRARY_CONFLICT",
  });

/**
 * 构造 PATCH 保存响应：存在基准快照时返回增量 delta，否则返回完整曲库行
 * @param saved 保存后的最新曲库行
 * @param base 客户端同步基准快照（compact 模式下提供）
 * @returns 完整曲库行或增量更新对象
 */
function changesResponse(saved: LibraryRow, base?: LibraryRow) {
  if (!base) return saved;
  return {
    version: saved.version,
    baseVersion: base.version,
    delta: libraryChanges.delta(base.data, saved.data),
  };
}

/**
 * 将逐字段变更合入当前曲库、校验关联完整性并刷新派生标签，发生字段或关联冲突时抛出 409
 * @param previous 当前已锁定的曲库数据
 * @param changes 客户端提交的逐字段变更列表
 * @returns 校验并规范化后的新曲库数据
 */
function applyChanges(
  previous: LibraryData,
  changes: readonly libraryChanges.LibraryChange[],
): LibraryData {
  // 先做字段级合并，同一字段已被他人修改时抛出带明细的 409 冲突
  const merged = libraryChanges.apply(previous, changes);
  if (merged.conflicts.length)
    throw Object.assign(conflict(), { conflicts: merged.conflicts });
  // 再校验曲目/版本/视频间的引用完整性，关联断裂时同样以 409 返回冲突说明
  let validated;
  try {
    validated = validateLibrary(merged.data);
  } catch (error) {
    const message = (error as Error).message;
    throw Object.assign(conflict(), {
      message: `关联数据发生变化：${message}`,
      conflicts: [{ group: "relations", field: null, id: "", reason: message }],
    });
  }
  // 依次重算派生标签并清理无用标签
  enforceRecordingStatus(validated);
  enforceUploaderTags(validated, previous);
  enforceReviewTags(validated, previous);
  cleanupUnusedLibraryTags(validated);
  return validated;
}

/**
 * 在事务行锁内保存 PATCH 提交的逐字段变更，无实质变化时复用当前版本，有变化时原子写库、归档并记录审计
 * @param pool 数据库连接池
 * @param changes 原始字段变更列表
 * @param options 可选配置：compact 增量回传开关、同步基准版本 baseVersion 及操作者 actor
 * @returns 最新曲库快照或基于 baseVersion 的增量 delta
 */
export async function saveLibraryChanges(
  pool: Pool,
  changes: unknown,
  {
    compact = false,
    baseVersion,
    actor,
  }: { compact?: boolean; baseVersion?: unknown; actor?: Actor | null } = {},
) {
  if (compact && typeof baseVersion !== "string")
    throw Object.assign(new Error("同步基准版本无效"), { status: 400 });
  try {
    libraryChanges.validate(changes);
  } catch (error) {
    (error as { status: number }).status = 400;
    throw error;
  }

  return transaction(pool, async (client) => {
    // 对主曲库行加 FOR UPDATE 锁，串行化所有曲库写入
    const current = await repository.lockLibrary(client);
    if (!current) throw conflict();
    let base: LibraryRow | undefined;
    if (compact && typeof baseVersion === "string") {
      base =
        baseVersion === current.version
          ? current
          : await readArchived(client, baseVersion);
    }
    // 合并变更并判等：无实质变化时直接返回，不产生空版本和历史快照
    const validated = applyChanges(current.data, changes);
    if (libraryChanges.equal(validated, current.data))
      return changesResponse(current, base);
    const version = randomUUID();
    const saved = await repository.replaceLibraryAtVersion(
      client,
      current,
      validated,
      version,
    );
    if (!saved) throw conflict();
    // 在同一事务内写入编辑审计日志
    await recordActivity(client, actor, "library.edit", {
      version,
      previousVersion: current.version,
      changes: libraryChanges.diff(current.data, validated),
    });
    return changesResponse(saved, base);
  });
}

/**
 * 保存整份曲库快照：首次创建传 null，替换已有曲库须校验 expectedVersion，版本过期抛出 409
 * @param pool 数据库连接池
 * @param data 原始全量曲库数据
 * @param expectedVersion 客户端读取到的云端修订号，首次初始化传 null
 * @param actor 可选操作者，用于写入审计日志
 * @returns 保存后的最新曲库记录
 */
export async function saveLibrary(
  pool: Pool,
  data: unknown,
  expectedVersion: unknown,
  actor?: Actor | null,
) {
  if (
    expectedVersion === undefined ||
    (expectedVersion !== null && typeof expectedVersion !== "string")
  )
    throw Object.assign(new Error("尚未读取云端版本，不能保存"), {
      status: 400,
    });

  let validated;
  try {
    validated = validateLibrary(data);
  } catch (error) {
    (error as { status: number }).status = 400;
    throw error;
  }
  enforceRecordingStatus(validated);
  cleanupUnusedLibraryTags(validated);
  const version = randomUUID();

  return transaction(pool, async (client) => {
    let saved: LibraryRow | undefined;
    let previous: LibraryData = {
      tags: [],
      tracks: [],
      versions: [],
      videos: [],
    };
    if (expectedVersion === null) {
      // 首次初始化主曲库，ON CONFLICT 冲突时 saved 为 undefined 并触发 409
      enforceUploaderTags(validated);
      enforceReviewTags(validated, null);
      saved = await repository.insertLibrary(client, validated, version);
    } else {
      // 在 FOR UPDATE 行锁内比对修订号，确保基于同一快照并发保存时后到一方收到 409 冲突
      const current = await repository.lockLibrary(client);
      if (current?.version !== expectedVersion) throw conflict();
      previous = current.data;
      enforceUploaderTags(validated, current.data);
      enforceReviewTags(validated, current.data);
      saved = await repository.replaceLibraryAtVersion(
        client,
        current,
        validated,
        version,
      );
    }
    if (!saved) throw conflict();
    // 与曲库写入在同一事务内记录全量保存审计差异
    await recordActivity(client, actor, "library.save", {
      version,
      previousVersion: expectedVersion,
      changes: libraryChanges.diff(previous, validated),
    });
    return saved;
  });
}
