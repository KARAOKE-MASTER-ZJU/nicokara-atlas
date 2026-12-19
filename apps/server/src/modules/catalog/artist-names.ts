import type { PoolClient } from "pg";
import { fail, newId } from "./model.js";

/** 演唱者名在整库内唯一。写入和导入都先拿这把锁，等前一批提交后再读取归属。 */
export async function lockArtistNames(client: PoolClient) {
  await client.query("LOCK TABLE artists IN SHARE ROW EXCLUSIVE MODE");
}

/**
 * 整批写完再判重，让同一批里可以交换两行的名字。
 * @param edits 这批改过名字的演唱者 id → 改动在批里的下标
 */
export async function checkArtistNames(
  client: PoolClient,
  edits: Map<string, number>,
) {
  if (!edits.size) return;
  const { rows } = await client.query<{
    id: string;
    name: string;
    owner: string;
  }>(
    `SELECT edited.id,edited.name,other.name AS owner FROM artists edited
      JOIN artists other ON other.name_key=edited.name_key AND other.id<>edited.id
      WHERE edited.id=ANY($1::text[])
      ORDER BY array_position($1,edited.id) DESC,other.id LIMIT 1`,
    [[...edits.keys()]],
  );
  const conflict = rows[0];
  if (conflict)
    throw Object.assign(
      fail(
        409,
        `演唱者「${conflict.name}」和「${conflict.owner}」是同一个名字`,
        "ARTIST_NAME_EXISTS",
      ),
      { index: edits.get(conflict.id) },
    );
}

/**
 * 企划导入交来的演唱者：按名字找（忽略大小写、全半角和空白），没有才建，已有的一律不动。
 * 同一份里重名的只建第一行。
 * @returns 要建的 artist.create 改动
 */
export async function missingArtists(
  client: PoolClient,
  artists: readonly { name: string; aliases: readonly string[] }[],
) {
  if (!artists.length) return [];
  const { rows } = await client.query<{ ord: number; fresh: boolean }>(
    `SELECT input.ord::int AS ord,
        NOT EXISTS (SELECT 1 FROM artists a WHERE a.name_key=artist_name_key(input.name))
        AND input.ord=min(input.ord) OVER (PARTITION BY artist_name_key(input.name)) AS fresh
      FROM unnest($1::text[]) WITH ORDINALITY AS input(name,ord)`,
    [artists.map((artist) => artist.name)],
  );
  return rows
    .filter((row) => row.fresh)
    .sort((a, b) => a.ord - b.ord)
    .map((row) => {
      const { name, aliases } = artists[row.ord - 1]!;
      return { type: "artist.create", id: newId("a"), data: { name, aliases } };
    });
}
