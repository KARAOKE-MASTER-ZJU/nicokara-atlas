export interface ReviewEntry {
  section?: "reviews" | "incomplete" | "automatic";
  kind: string;
  ref?: string;
  title?: string;
  detail?: string;
}

// c 是当前目录，$1 是共享规则中的自动处理种类（旧目录只有 kind）。
export const openReviewRows = `
  SELECT n.entry || jsonb_build_object('actionable', coalesce(n.entry->>'section'='reviews',false)) AS entry
  FROM jsonb_array_elements(c.reviews) n(entry)
  WHERE coalesce(n.entry->>'section','reviews')='reviews'
    AND NOT (coalesce(n.entry->>'kind','')=ANY($1::text[]))
    AND NOT EXISTS (SELECT 1 FROM songs s WHERE s.external_ref=n.entry->>'ref')
    AND NOT EXISTS (SELECT 1 FROM import_ignored_refs i
                    WHERE i.source=c.source AND i.ref=n.entry->>'ref')`;

// 采集器可能只交新歌。已入库的偶像大师歌曲直接查曲库当前的演唱者、分类和站内 ID。
const incompleteRows = `
  WITH RECURSIVE paths(id,names) AS (
    SELECT id,ARRAY[name] FROM categories WHERE parent_id IS NULL
    UNION ALL SELECT child.id,paths.names || child.name FROM categories child
              JOIN paths ON child.parent_id=paths.id
  )
  SELECT jsonb_build_object(
      'kind','imported_without_artist','ref',s.external_ref,'title',s.title,
      'artists',s.artists,'aliases',s.aliases,'note',s.note,'songId',s.id,
      'detail','曲库中还没有填写演唱者',
      'categories',(SELECT coalesce(jsonb_agg(paths.names ORDER BY paths.names),'[]'::jsonb)
                    FROM song_categories sc JOIN paths ON paths.id=sc.category_id WHERE sc.song_id=s.id)
    ) AS entry
  FROM songs s WHERE c.source=$3 AND starts_with(s.external_ref,$4)
    AND s.status='active' AND cardinality(s.artists)=0
  UNION ALL
  SELECT n.entry || '{"songId":null}'::jsonb
  FROM jsonb_array_elements(c.reviews) n(entry) WHERE c.status='pending'
    AND n.entry->>'section'='incomplete'
    AND NOT EXISTS (SELECT 1 FROM songs s WHERE s.external_ref=n.entry->>'ref')
    AND NOT EXISTS (SELECT 1 FROM import_ignored_refs i WHERE i.source=c.source AND i.ref=n.entry->>'ref')`;

const ignoredRows = `
  SELECT coalesce(
    (SELECT n.entry FROM jsonb_array_elements(origin.reviews) n(entry)
     WHERE n.entry->>'ref'=i.ref AND n.entry->>'section'='reviews' LIMIT 1),
    jsonb_build_object('ref',i.ref,'title',i.ref,'kind','')
  ) AS entry
  FROM import_ignored_refs i LEFT JOIN import_catalogs origin ON origin.id=i.catalog_id
  WHERE i.source=c.source`;

const entries = (rows: string) =>
  `(SELECT coalesce(jsonb_agg(r.entry ORDER BY r.entry->>'title',r.entry->>'ref'),'[]'::jsonb)
    FROM (${rows}) r)`;

export const previewReviewColumns = `${entries(openReviewRows)} AS reviews,
  ${entries(incompleteRows)} AS incomplete, ${entries(ignoredRows)} AS ignored`;
