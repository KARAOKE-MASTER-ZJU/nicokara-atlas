import type { PoolClient } from "pg";
import { fail } from "./model.js";

// ord 区分同一个分类里的名字和每条别名，包括重复提交两次的同一条别名。
const categoryLabels = `SELECT c.id,c.name,n.label,n.ord,category_name_key(n.label) AS key
  FROM categories c, unnest(array_prepend(c.name,c.aliases)) WITH ORDINALITY AS n(label,ord)`;

/** 分类名在整库内唯一。写入和导入都先拿这把锁，等前一批提交后再读取归属。 */
export async function lockCategoryNames(client: PoolClient) {
  await client.query("LOCK TABLE categories IN SHARE ROW EXCLUSIVE MODE");
}

/** 整批写完再判重，让合并分类时可以先把旧名移给目标，再删除原分类。 */
export async function checkCategoryNames(
  client: PoolClient,
  edits: Map<string, number>,
) {
  if (!edits.size) return;
  const { rows } = await client.query<{
    id: string;
    label: string;
    owner: string;
  }>(
    `WITH labels AS (${categoryLabels})
      SELECT edited.id,edited.label,other.name AS owner FROM labels edited
      JOIN labels other ON other.key=edited.key AND (other.id,other.ord)<>(edited.id,edited.ord)
      WHERE edited.id=ANY($1::text[])
      ORDER BY array_position($1,edited.id) DESC,edited.ord,other.id,other.ord LIMIT 1`,
    [[...edits.keys()]],
  );
  const conflict = rows[0];
  if (conflict)
    throw Object.assign(
      fail(
        400,
        `「${conflict.label}」和分类「${conflict.owner}」的名字或别名重复`,
        "CATEGORY_NAME_EXISTS",
      ),
      { index: edits.get(conflict.id) },
    );
}

/** 为导入目录里的每种写法找规范化的名字和已有分类。未收录的名字由导入方建一次。 */
export async function lookupCategoryNames(
  client: PoolClient,
  labels: string[],
) {
  const { rows } = await client.query<{
    label: string;
    key: string;
    id: string | null;
  }>(
    `WITH requested AS (SELECT label,category_name_key(label) AS key FROM unnest($1::text[]) AS input(label)),
      existing AS (${categoryLabels})
      SELECT requested.label,requested.key,existing.id FROM requested LEFT JOIN existing USING (key)`,
    [labels],
  );
  return new Map(rows.map((row) => [row.label, row]));
}
