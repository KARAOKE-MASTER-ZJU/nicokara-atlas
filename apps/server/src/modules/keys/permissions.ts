import type { Actor } from "@/modules/accounts/model.js";
import { fail, isRecord } from "@/modules/catalog/model.js";

interface Permission {
  // 添加 Key 时显示的名字
  readonly label: string;
  // 能领的工作程序任务种类：同名或以「名字:」开头的（如 import:lovelive）
  readonly jobs?: readonly string[];
  // 能交企划目录、查已有编号
  readonly catalogs?: boolean;
  readonly reportVocal?: boolean;
  readonly submitVideos?: boolean;
  readonly reviewVideos?: boolean;
  readonly readFullCatalog?: boolean;
  // 在曲库写入里按受信任账号对待（能改的字段仍只限 fields）：资源状态可任意改，
  // 可改已有歌曲的曲名、演唱者、分组，可排除和恢复歌曲。不影响曲库写入以外的接口
  readonly curateCatalog?: boolean;
  // 曲库写入接口允许的字段，按具体操作列出，例如 song.create 和 video.update。
  readonly fields?: Readonly<Partial<Record<string, readonly string[]>>>;
}

/**
 * API Key 能被授予的权限（api_keys.scopes 里存这里的名字）。本站作为发 Key 的一方只做访问控制：
 * 每项写明允许什么，不管持 Key 的程序拿去怎么用。加一种 Key 就在这里加一项，接口不用变
 */
export const KEY_PERMISSIONS = {
  import: { label: "企划导入", jobs: ["import"], catalogs: true },
  vocal: {
    label: "人声检测",
    reportVocal: true,
    fields: { "video.update": ["vocal", "vocalScores"] },
  },
  collect: {
    label: "收录",
    submitVideos: true,
    readFullCatalog: true,
    fields: {
      "song.create": ["title", "artists", "aliases"],
      "video.update": ["songId"],
    },
  },
  review: {
    label: "审核",
    reviewVideos: true,
    readFullCatalog: true,
    fields: { "video.update": ["status"] },
  },
  curate: {
    label: "整理曲库",
    readFullCatalog: true,
    curateCatalog: true,
    fields: {
      "song.create": ["title", "artists", "aliases", "categoryIds", "groupId"],
      "song.update": [
        "title",
        "artists",
        "aliases",
        "categoryIds",
        "groupId",
        "status",
      ],
      "video.update": ["songId", "vocal", "status"],
    },
  },
} as const satisfies Record<string, Permission>;

export type KeyPermission = keyof typeof KEY_PERMISSIONS;

export const isKeyPermission = (name: unknown): name is KeyPermission =>
  typeof name === "string" && Object.hasOwn(KEY_PERMISSIONS, name);

/** 这个 Key 被授予的各项权限；不是 Key 时为空 */
function granted(actor: Actor): Permission[] {
  if (actor.kind !== "key") return [];
  return (actor.scopes ?? [])
    .filter(isKeyPermission)
    .map((name) => KEY_PERMISSIONS[name]);
}

/** Key 能不能领这种任务 */
export const canRunJob = (actor: Actor, kind: string) =>
  granted(actor).some((permission) =>
    (permission.jobs ?? []).some(
      (job) => kind === job || kind.startsWith(job + ":"),
    ),
  );

/** Key 能不能交企划目录、查已有编号 */
export const canSubmitCatalogs = (actor: Actor) =>
  granted(actor).some((permission) => permission.catalogs);

const keyForbidden = () =>
  fail(403, "这个 API Key 没有这项操作的权限", "KEY_FORBIDDEN");

/** 登录账号另按账号分级检查。 */
export function keyAllows(
  actor: Actor,
  action:
    | "submitVideos"
    | "reviewVideos"
    | "readFullCatalog"
    | "reportVocal"
    | "curateCatalog",
) {
  return (
    actor.kind !== "key" ||
    granted(actor).some((permission) => permission[action])
  );
}

export function requireKeyAction(
  actor: Actor,
  action: Parameters<typeof keyAllows>[1],
) {
  if (!keyAllows(actor, action)) throw keyForbidden();
}

/**
 * 审核 Key 能做的状态变化：待入库、未审核的资源可以通过或排除；待入库的还可以转为未审核
 * （先放进公开曲库等人声检测，之后再审）。已通过、已排除的不能改回去；重复同一个决定允许重试。
 */
export function checkKeyVideoReview(
  actor: Actor,
  current: string,
  requested: unknown,
) {
  requireKeyAction(actor, "reviewVideos");
  if (requested === current) {
    if (["reviewed", "rejected", "unreviewed"].includes(current)) return;
    throw keyForbidden();
  }
  const allowed =
    current === "pending"
      ? ["reviewed", "rejected", "unreviewed"]
      : current === "unreviewed"
        ? ["reviewed", "rejected"]
        : [];
  if (!allowed.includes(requested as string)) throw keyForbidden();
}

/** 曲库的一批写入必须逐项获得授权；同一个 Key 的多项权限可以合用。 */
export function checkKeyChanges(actor: Actor, changes: readonly unknown[]) {
  if (actor.kind !== "key") return;
  const fields = new Map<string, Set<string>>();
  for (const permission of granted(actor))
    for (const [type, names] of Object.entries(permission.fields ?? {}))
      for (const name of names ?? [])
        fields.set(type, (fields.get(type) ?? new Set()).add(name));
  for (const change of changes) {
    const type = isRecord(change) ? change.type : undefined;
    const allowed = typeof type === "string" ? fields.get(type) : undefined;
    const data = isRecord(change) && isRecord(change.data) ? change.data : null;
    if (
      !allowed ||
      !data ||
      !Object.keys(data).length ||
      !Object.keys(data).every((name) => allowed.has(name))
    )
      throw keyForbidden();
  }
}
