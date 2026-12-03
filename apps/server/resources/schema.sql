-- 数据库结构的唯一来源：服务启动时整份执行，测试也从这里取表定义。
-- 所有语句必须可重复执行（if not exists / add column if not exists）。

-- 曲库
create table if not exists library_state (
  id text primary key check (id = 'main'),
  data jsonb not null,
  version text not null
);
create table if not exists library_history (
  version text primary key,
  data jsonb not null,
  saved_at timestamptz not null default now()
);
create index if not exists library_history_saved_at on library_history (saved_at desc, version);

-- 账户
create table if not exists profiles (
  id uuid primary key,
  username text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_unique on profiles (lower(username));
alter table profiles add column if not exists password_hash text;
alter table profiles add column if not exists must_change_password boolean not null default true;
-- 预留给用户分级（user | trusted | admin），暂未使用
alter table profiles add column if not exists role text not null default 'user';
create table if not exists user_sessions (
  token_hash text primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists admins (
  id uuid primary key,
  email text not null,
  password_hash text not null,
  enabled boolean not null default true
);
create unique index if not exists admins_email_unique on admins (lower(email));
create table if not exists admin_sessions (
  token_hash text primary key,
  admin_id uuid not null references admins(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists account_activity (
  id uuid primary key,
  created_at timestamptz not null default now(),
  actor_id text not null,
  actor_name text not null,
  actor_kind text not null,
  action text not null,
  details jsonb not null
);
create index if not exists account_activity_time on account_activity (created_at desc);

-- 收藏
create table if not exists user_favorites (
  profile_id uuid not null references profiles(id) on delete cascade,
  item_id text not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, item_id)
);
create table if not exists user_favorite_collections (
  profile_id uuid not null references profiles(id) on delete cascade,
  id text not null,
  name text not null,
  item_ids jsonb not null default '[]',
  created_at timestamptz not null default now(),
  primary key (profile_id, id)
);
create table if not exists user_resource_preferences (
  profile_id uuid not null,
  track_id text not null,
  video_id text not null,
  primary key (profile_id, track_id)
);

-- 点歌
create table if not exists ktv_batches (
  id uuid primary key,
  items jsonb not null,
  status text not null default 'queued',
  completed integer not null default 0,
  succeeded integer not null default 0,
  failed integer not null default 0,
  attempts integer not null default 0,
  results jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table ktv_batches add column if not exists item_attempts jsonb not null default '{}';
alter table ktv_batches add column if not exists resource_error jsonb;
create index if not exists ktv_batch_queue on ktv_batches (created_at) where status in ('queued', 'running');

-- B 站搜索限速状态与请求缓存
create table if not exists search_runtime_state (
  id text primary key,
  data jsonb not null
);
create table if not exists search_request_cache (
  key text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
