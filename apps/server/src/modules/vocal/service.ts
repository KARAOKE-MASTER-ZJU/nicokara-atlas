import type { Pool } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { setVideoVocalTag } from "@/modules/catalog/changes.js";
import { checkId, fail, isRecord } from "@/modules/catalog/model.js";

/** 资源的人声取值（就是对应的标签 id） */
const VOCAL_VALUES = [
  "on",
  "off",
  "vocal-unmarked",
  "vocal-pending-confirmation",
];

/**
 * 设置一条资源的人声。`vocal` 权限就是人声的管理权限，改哪些、什么时候改由持 Key 的程序决定
 * @param pool 数据库连接池
 * @param videoId 资源 id
 * @param input `{ vocal }`
 * @param actor 带 `vocal` 权限的 API Key
 */
export async function setVocal(
  pool: Pool,
  videoId: string,
  input: unknown,
  actor: Actor,
) {
  if (actor.kind !== "key" || !(actor.scopes ?? []).includes("vocal"))
    throw fail(403, "这个 API Key 没有人声的权限", "SCOPE_FORBIDDEN");
  const vocal = isRecord(input) ? input.vocal : undefined;
  if (typeof vocal !== "string" || !VOCAL_VALUES.includes(vocal))
    throw fail(400, "vocal 只能是 " + VOCAL_VALUES.join("、"));
  return setVideoVocalTag(pool, checkId(videoId, "资源"), vocal, actor);
}
