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

export const conflict = () =>
  Object.assign(new Error("云端曲库已有更新，本机修改已保留"), {
    status: 409,
    code: "LIBRARY_CONFLICT",
  });

function changesResponse(saved: LibraryRow, base?: LibraryRow) {
  if (!base) return saved;
  return {
    version: saved.version,
    baseVersion: base.version,
    delta: libraryChanges.delta(base.data, saved.data),
  };
}

/** 把逐字段修改合入当前曲库，并重新检查关联、更新派生标签。如果同一字段已被别人改过，或修改会破坏关联，抛出带冲突明细的 409 错误。 */
function applyChanges(
  previous: LibraryData,
  changes: readonly libraryChanges.LibraryChange[],
): LibraryData {
  const merged = libraryChanges.apply(previous, changes);
  if (merged.conflicts.length)
    throw Object.assign(conflict(), { conflicts: merged.conflicts });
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
  enforceRecordingStatus(validated);
  enforceUploaderTags(validated, previous);
  enforceReviewTags(validated, previous);
  cleanupUnusedLibraryTags(validated);
  return validated;
}

/** 保存 PATCH 提交的字段变更。无实际变化时沿用当前版本，有变化时把曲库、历史和编辑记录一起提交。 */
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
    const current = await repository.lockLibrary(client);
    if (!current) throw conflict();
    let base: LibraryRow | undefined;
    if (compact && typeof baseVersion === "string") {
      base =
        baseVersion === current.version
          ? current
          : await readArchived(client, baseVersion);
    }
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
    await recordActivity(client, actor, "library.edit", {
      version,
      previousVersion: current.version,
      changes: libraryChanges.diff(current.data, validated),
    });
    return changesResponse(saved, base);
  });
}

/** 保存整份曲库。首次创建传 null，替换已有曲库须带上读到的修订号，过期会返回 409。 */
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
      enforceUploaderTags(validated);
      enforceReviewTags(validated, null);
      saved = await repository.insertLibrary(client, validated, version);
    } else {
      // 写入前在行锁内再比对版本，两个用户基于同一份快照保存时，后到的一方能看到冲突。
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
    await recordActivity(client, actor, "library.save", {
      version,
      previousVersion: expectedVersion,
      changes: libraryChanges.diff(previous, validated),
    });
    return saved;
  });
}
