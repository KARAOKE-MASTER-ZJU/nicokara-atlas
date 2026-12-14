alter table import_catalogs drop constraint import_catalogs_status_check;
alter table import_catalogs add check (
  status in ('pending', 'imported', 'discarded', 'superseded', 'completed')
);

-- 保留忽略的编号和原目录的位置，恢复时可展示当时的曲名和原因。
create table import_ignored_refs (
  source text not null references import_sources(id) on delete cascade,
  ref text not null,
  catalog_id bigint references import_catalogs(id) on delete set null,
  primary key (source, ref)
);
