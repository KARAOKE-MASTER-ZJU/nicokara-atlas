-- Additive sidecar migration. Does not modify library_state or manual library fields.
create table if not exists metadata_projects (
  id text primary key, name text not null, source text not null unique
);
create table if not exists metadata_entities (
  id text primary key,
  kind text not null check(kind in ('track','version','performer')),
  project_id text not null references metadata_projects(id),
  source_data jsonb not null,
  manual_data jsonb not null default '{}',
  library_entity_id text,
  updated_at timestamptz not null default now()
);
create table if not exists metadata_version_tracks (
  version_id text primary key references metadata_entities(id),
  track_id text not null references metadata_entities(id)
);
create table if not exists metadata_version_performers (
  version_id text not null references metadata_entities(id),
  performer_id text not null references metadata_entities(id),
  primary key(version_id,performer_id)
);
create table if not exists metadata_sources (
  id text not null, entity_id text not null references metadata_entities(id),
  source_id text not null, url text not null, collected_at timestamptz not null,
  primary key(id,entity_id)
);
create table if not exists metadata_reviews (
  id text primary key, reason text not null, evidence jsonb not null,
  status text not null default 'pending' check(status in ('pending','resolved','ignored'))
);
-- Effective metadata gives human edits priority; collectors only write source_data.
create or replace view metadata_effective as
select id,kind,project_id,source_data || manual_data as data,library_entity_id from metadata_entities;
-- Supabase: these are server-only staging tables. No anon/authenticated grants.
alter table metadata_projects enable row level security;
alter table metadata_entities enable row level security;
alter table metadata_version_tracks enable row level security;
alter table metadata_version_performers enable row level security;
alter table metadata_sources enable row level security;
alter table metadata_reviews enable row level security;
