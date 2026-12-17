import type { CatalogVideo } from "@atlas/shared/rules/catalog";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { requireKeyAction } from "@/modules/keys/permissions.js";

/** 人声检测需要的资源字段；分数只在有记录时返回。 */
export type VocalCandidate = Pick<
  CatalogVideo,
  | "id"
  | "bvid"
  | "page"
  | "cid"
  | "durationSec"
  | "vocal"
  | "available"
  | "updatedAt"
  | "vocalScores"
>;

type Row = Record<string, unknown>;

function toVocalCandidate(row: Row): VocalCandidate {
  return {
    id: row.id as string,
    bvid: row.bvid as string,
    page: row.page as number,
    cid: Number(row.cid),
    durationSec: row.duration_sec as number | null,
    vocal: row.vocal as VocalCandidate["vocal"],
    available: row.available as boolean,
    updatedAt: row.updated_at as string,
    ...(row.vocal_scores != null && {
      vocalScores: row.vocal_scores as CatalogVideo["vocalScores"],
    }),
  };
}

/**
 * 人声检测程序要处理的资源：公开（不含待入库和已排除）、可用、人声还没判断。
 * 只返回检测需要的字段和已有分数，不再让工作程序每轮下载整份曲库。
 * @param db 数据库查询对象
 * @param actor 调用者；Key 须有「人声检测」权限
 */
export async function readVocalCandidates(db: DatabaseQuery, actor: Actor) {
  requireKeyAction(actor, "reportVocal");
  const { rows } = await db.query<Row>(
    `SELECT id,bvid,page,cid,duration_sec,vocal,available,vocal_scores,
      to_json(updated_at)#>>'{}' AS updated_at
      FROM videos
      WHERE status NOT IN ('rejected','pending') AND available AND vocal='unknown'
      ORDER BY created_at,id`,
  );
  return { videos: rows.map(toVocalCandidate) };
}
