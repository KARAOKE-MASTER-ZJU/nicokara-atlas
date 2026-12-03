import { validateLibrary } from "@atlas/shared/rules/backup-data";
import { diff } from "@atlas/shared/rules/library-changes";
import type { LibraryConflict } from "@atlas/shared/rules/library-changes";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import {
  libraryMerge,
  resolveLibraryMerge,
} from "@/domain/library/sync-merge.ts";
import type { ConflictChoice } from "@/domain/library/sync-merge.ts";
import type {
  CloudCatalog,
  LibraryTransport,
} from "@/services/api/catalog-client.ts";
import { ApiError, errorMessage, isRecord } from "@/services/api/http.ts";
import type { CatalogCache } from "@/services/storage/catalog-cache.ts";

export type SyncStatus =
  | "local"
  | "connecting"
  | "synced"
  | "updated"
  | "pending"
  | "saving"
  | "error"
  | "conflict";

export interface SyncState {
  readonly status: SyncStatus;
  readonly message: string;
  readonly retryable?: boolean;
}

export interface CommittedCatalog {
  readonly document: CatalogSnapshot;
  readonly cache: CatalogCache;
}

export interface ConflictReview {
  readonly local: CatalogSnapshot;
  readonly remote: CloudCatalog;
  readonly conflicts: readonly LibraryConflict[];
}

interface Dependencies {
  readonly api: LibraryTransport;
  readonly read: () => CommittedCatalog;
  readonly write: (
    expected: CatalogCache,
    document: CatalogSnapshot,
    baseline: string | null,
    dirty: boolean,
  ) => Promise<boolean>;
  readonly paused: () => boolean;
  readonly online: () => boolean;
  readonly signedIn: () => boolean;
  readonly onState: (state: SyncState) => void;
}

export type ConflictBackup = (
  reason: string,
  document: CatalogSnapshot,
) => Promise<void>;
export type ConflictResolution =
  | { use: "remote" }
  | { use: "fields"; choices: ReadonlyMap<string, ConflictChoice> };

const baselineFor = (snapshot: CloudCatalog, dirty: boolean) =>
  JSON.stringify(
    dirty
      ? { version: snapshot.version, data: snapshot.document }
      : { version: snapshot.version },
  );

function savedBase(cache: CatalogCache): CloudCatalog | undefined {
  if (!cache.version) return;
  try {
    const value: unknown = JSON.parse(cache.baseline ?? "null");
    if (isRecord(value) && value.version === cache.version && value.data) {
      return { document: validateLibrary(value.data), version: cache.version };
    }
  } catch {
    /* A legacy or incomplete base may still be recovered from the server. */
  }
}

function sameDocument(base: CatalogSnapshot, local: CatalogSnapshot) {
  return !diff(base, local).length;
}

export function createLibrarySync({
  api,
  read,
  write,
  paused,
  online,
  signedIn,
  onState,
}: Dependencies) {
  let state: SyncState = { status: "connecting", message: "正在连接共享曲库…" };
  let inFlight: Promise<boolean> | undefined;
  let queued = false;
  let resolving = false;
  let acknowledged:
    { sent: CommittedCatalog; remote: CloudCatalog } | undefined;

  function announce(status: SyncStatus, message: string, retryable?: boolean) {
    state = { status, message, retryable };
    onState(state);
  }

  function conflict(
    message = "同一字段或关联数据发生冲突 · 本机修改已保留，请处理冲突",
  ) {
    acknowledged = undefined;
    announce("conflict", message);
    return false;
  }

  async function acceptResponse() {
    const reply = acknowledged;
    if (!reply) return false;
    const current = read();
    const { sent, remote } = reply;
    let next = remote.document;
    let dirty = false;
    if (current.cache !== sent.cache) {
      const replayed = libraryMerge(
        sent.document,
        current.document,
        remote.document,
      );
      if (replayed.conflicts.length)
        return conflict(
          "同步期间同一字段发生修改 · 本机修改已保留，请处理冲突",
        );
      try {
        next = validateLibrary(replayed.data);
      } catch {
        return conflict();
      }
      dirty = !sameDocument(remote.document, next);
    }
    if (
      !(await write(current.cache, next, baselineFor(remote, dirty), dirty))
    ) {
      if (!paused()) queued = true;
      else announce("pending", "已保存到本机 · 编辑结束后继续同步");
      return false;
    }
    acknowledged = undefined;
    if (dirty) {
      announce("pending", "已保存到本机 · 等待同步最新修改");
      queued = true;
    } else announce("synced", "已同步到云端");
    return true;
  }

  async function publish(local: CommittedCatalog) {
    if (!signedIn()) {
      announce("pending", "已保存到本机 · 登录后同步");
      return false;
    }
    announce("saving", "已保存到本机 · 正在同步云端…");
    let base = savedBase(local.cache);
    let remote: CloudCatalog;
    if (!base) {
      const head = await api.read();
      if (
        head &&
        !local.cache.version &&
        sameDocument(head.document, local.document)
      ) {
        // A guarded creation may have succeeded even if the connection dropped before its reply.
        remote = head;
        acknowledged = { remote, sent: local };
        return acceptResponse();
      }
      if (head && local.cache.version) {
        base =
          head.version === local.cache.version
            ? head
            : ((await api.readVersion(local.cache.version)) ?? undefined);
      }
      if (!base && (head || local.cache.version)) {
        return conflict("云端版本与本机修改不同 · 已保留本机曲库，请处理冲突");
      }
      // No exact base and no remote row: only a version-guarded creation is safe.
      if (paused() || !signedIn() || read().cache !== local.cache) {
        if (!paused()) queued = true;
        return false;
      }
    }
    if (!base) remote = await api.replace(local.document, null);
    else {
      try {
        remote = await api.patch(base, diff(base.document, local.document));
      } catch (error) {
        if (!(error instanceof ApiError) || ![405, 501].includes(error.status))
          throw error;
        if (paused() || !signedIn() || read().cache !== local.cache) {
          if (!paused()) queued = true;
          return false;
        }
        remote = await api.replace(local.document, base.version);
      }
    }
    acknowledged = { sent: local, remote };
    return acceptResponse();
  }

  async function pull(local: CommittedCatalog) {
    if (!local.cache.version) announce("connecting", "正在连接共享曲库…");
    const since =
      local.cache.version && local.cache.document
        ? { version: local.cache.version, document: local.cache.document }
        : undefined;
    const remote = await api.read(since);
    if (!remote || remote.version === since?.version) {
      if (read().cache !== local.cache || paused()) return false;
      announce(
        "synced",
        remote
          ? "已连接云端 · 曲库未变化"
          : "云端暂无曲库 · 当前数据保存在本机",
      );
      return true;
    }
    if (
      !(await write(
        local.cache,
        remote.document,
        baselineFor(remote, false),
        false,
      ))
    ) {
      if (!paused()) queued = true;
      return false;
    }
    if (since) announce("updated", "云端曲库已有更新 · 已载入最新版本");
    else announce("synced", "已连接云端 · 当前修改已同步");
    return true;
  }

  async function step() {
    if (resolving || state.status === "conflict") return false;
    const local = read();
    if (paused()) {
      if (local.cache.dirty)
        announce("pending", "已保存到本机 · 编辑结束后继续同步");
      return false;
    }
    if (!online() && !acknowledged) {
      announce(
        local.cache.dirty ? "pending" : "error",
        local.cache.dirty
          ? "已保存到本机 · 网络恢复后继续同步"
          : "网络未连接 · 正在使用本机曲库",
      );
      return false;
    }
    try {
      if (acknowledged) return await acceptResponse();
      return local.cache.dirty ? await publish(local) : await pull(local);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "LIBRARY_CONFLICT" || error.status === 409)
      )
        return conflict();
      const retryable =
        error instanceof ApiError
          ? [408, 429, 502, 503, 504].includes(error.status)
          : error instanceof TypeError ||
            (error instanceof Error &&
              ["TimeoutError", "AbortError"].includes(error.name));
      announce(
        "error",
        (read().cache.dirty
          ? "已保存到本机 · 同步失败："
          : "正在使用本机曲库 · 云端连接失败：") + errorMessage(error),
        retryable,
      );
      return false;
    }
  }

  function run() {
    queued = true;
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(async () => {
          let ok = false;
          while (queued) {
            queued = false;
            ok = await step();
          }
          return ok;
        })
        .finally(() => {
          inFlight = undefined;
          if (queued) void run();
        });
    }
    return inFlight;
  }

  async function inspect(): Promise<ConflictReview> {
    const local = read();
    const remote = await api.read();
    if (!remote) throw new Error("云端暂无曲库，请保留本机数据");
    const base =
      savedBase(local.cache) ??
      (local.cache.version
        ? ((await api.readVersion(local.cache.version)) ?? undefined)
        : undefined);
    return {
      local: local.document,
      remote,
      conflicts: base
        ? libraryMerge(base.document, local.document, remote.document).conflicts
        : [],
    };
  }

  async function resolve(
    resolution: ConflictResolution,
    backup: ConflictBackup,
  ) {
    if (inFlight || resolving || paused() || state.status !== "conflict")
      throw new Error("同步正在进行，请稍后重试");
    resolving = true;
    try {
      const local = read(),
        remote = await api.read();
      if (!remote) throw new Error("云端暂无曲库，请保留本机数据");
      let document = remote.document;
      if (resolution.use === "fields") {
        const base =
          savedBase(local.cache) ??
          (local.cache.version
            ? ((await api.readVersion(local.cache.version)) ?? undefined)
            : undefined);
        if (!base) throw new Error("云端已不保留同步基准，请先下载本机备份");
        document = resolveLibraryMerge(
          base.document,
          local.document,
          remote.document,
          resolution.choices,
        );
      }
      await backup(
        resolution.use === "fields"
          ? "字段冲突合并前自动备份"
          : "云端冲突处理前自动备份",
        local.document,
      );
      if (!signedIn()) throw new Error("请重新登录后处理冲突");
      const dirty =
        resolution.use === "fields" && !sameDocument(remote.document, document);
      if (
        !(await write(local.cache, document, baselineFor(remote, dirty), dirty))
      )
        throw new Error("本机曲库已有更新，请重新核对");
      if (!dirty) {
        announce(
          "synced",
          resolution.use === "remote"
            ? "已载入最新云端曲库 · 本机原数据已备份"
            : "冲突已合并并同步",
        );
        return true;
      }
      announce("pending", "已合并到本机 · 正在同步");
    } finally {
      resolving = false;
    }
    return run();
  }

  return { run, inspect, resolve };
}
