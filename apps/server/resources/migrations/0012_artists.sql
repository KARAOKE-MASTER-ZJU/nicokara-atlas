-- 演唱者：歌曲 artists 里写的名字加别名（声优、全名、其他写法），让 artist:声优名 能搜到署角色名的歌。
-- 和歌曲只靠名字对上，没有外键：删掉一行不影响任何歌，改歌的演唱者也不动这张表。
-- 名字比对忽略大小写、全半角和空白（「唐 可可」与「唐可可」是同一个名字）。
create function artist_name_key(label text) returns text
  language sql immutable strict parallel safe
  return lower(regexp_replace(normalize(label, NFKC), '[[:space:]   ﻿]', '', 'g')
    collate pg_catalog."und-x-icu");

create table artists (
  id text primary key check (starts_with(id, 'a_')),
  name text not null,
  -- 同一批编辑可以交换两行的名字，提交时两个名字必须各有归属。
  name_key text generated always as (artist_name_key(name)) stored,
  constraint artists_name_unique unique (name_key) deferrable initially deferred,
  aliases text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table audit_log drop constraint audit_log_entity_check;
alter table audit_log add constraint audit_log_entity_check
  check (entity in ('song', 'video', 'category', 'artist'));
