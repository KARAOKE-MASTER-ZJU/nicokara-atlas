import type { Actor } from "@/modules/accounts/model.js";
import { fail, isRecord } from "@/modules/catalog/model.js";

interface Permission {
  // 添加 Key 时显示的名字
  readonly label: string;
  // 能领的工作程序任务种类：同名或以「名字:」开头的（如 import:lovelive）
  readonly jobs?: readonly string[];
  // 能交企划目录、查已有编号
  readonly catalogs?: boolean;
  // 能通过曲库的统一写入接口（/api/changes、PATCH /api/videos/:id 等）修改的字段，按记录类型列出
  readonly fields?: Readonly<Partial<Record<string, readonly string[]>>>;
}

/**
 * API Key 能被授予的权限（api_keys.scopes 里存这里的名字）。本站作为发 Key 的一方只做访问控制：
 * 每项写明允许什么，不管持 Key 的程序拿去怎么用。加一种 Key 就在这里加一项，接口不用变
 */
export const KEY_PERMISSIONS = {
  import: { label: "企划导入", jobs: ["import"], catalogs: true },
  vocal: { label: "人声检测", fields: { video: ["vocal"] } },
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

/**
 * 曲库写入时 Key 的权限：只能改已有记录（`<类型>.update`），改的每个字段都要被授予；
 * 新建、删除和没授予的字段一律 403。登录账号不在这里检查，按账号分级走
 * @param actor 操作者
 * @param changes 这批修改（已确认是数组）
 */
export function checkKeyChanges(actor: Actor, changes: readonly unknown[]) {
  if (actor.kind !== "key") return;
  const fields = new Map<string, Set<string>>();
  for (const permission of granted(actor))
    for (const [entity, names] of Object.entries(permission.fields ?? {}))
      for (const name of names ?? [])
        fields.set(entity, (fields.get(entity) ?? new Set()).add(name));
  for (const change of changes) {
    const type = isRecord(change) ? change.type : undefined;
    const [entity, verb] = typeof type === "string" ? type.split(".") : [];
    const allowed = entity ? fields.get(entity) : undefined;
    const data = isRecord(change) && isRecord(change.data) ? change.data : null;
    if (
      verb !== "update" ||
      !allowed ||
      !data ||
      !Object.keys(data).length ||
      !Object.keys(data).every((name) => allowed.has(name))
    )
      throw fail(403, "这个 API Key 没有这项修改的权限", "KEY_FORBIDDEN");
  }
}
