create table if not exists library_state (
  id text primary key check (id = 'main'),
  data jsonb not null,
  version text not null
);
create table if not exists profiles (
  id uuid primary key,
  username text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_unique on profiles (lower(username));
alter table profiles add column if not exists password_hash text;
alter table profiles add column if not exists must_change_password boolean not null default true;
create table if not exists user_sessions (
  token_hash text primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists user_favorites (
  profile_id uuid not null references profiles(id) on delete cascade,
  item_id text not null,
  created_at timestamptz not null default now(),
  primary key(profile_id, item_id)
);
create table if not exists user_favorite_collections (
  profile_id uuid not null references profiles(id) on delete cascade,
  id text not null,
  name text not null,
  item_ids jsonb not null default '[]',
  created_at timestamptz not null default now(),
  primary key(profile_id,id)
);
create table if not exists admins (
  id uuid primary key,
  email text not null,
  password_hash text not null,
  enabled boolean not null default true
);
create unique index if not exists admins_email_unique on admins(lower(email));
create table if not exists admin_sessions (
  token_hash text primary key,
  admin_id uuid not null references admins(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists library_history (
  version text primary key,
  data jsonb not null,
  saved_at timestamptz not null default now()
);
create table if not exists migration_runs (
  id text primary key,
  source_version text not null,
  completed_at timestamptz not null default now(),
  details jsonb not null
);
