-- 数据库结构的唯一来源：服务启动时整份执行，测试也从这里取表定义。
-- 所有语句必须可重复执行（if not exists / add column if not exists）。

-- 曲库（见 docs/redesign.md §3）
create table if not exists tags (
  id text primary key,
  name text not null,
  scope text not null check (scope in ('song', 'video')),
  kind text not null default 'custom' check (kind in ('series', 'performer', 'attribute', 'uploader', 'custom')),
  sidebar_group text,
  sort_order integer,
  aliases text[] not null default '{}',
  uploader_mid bigint,
  updated_at timestamptz not null default now()
);
create unique index if not exists tags_uploader_mid on tags (uploader_mid) where uploader_mid is not null;
insert into tags (id, name, scope, kind, sidebar_group) values
  ('on', 'On Vocal', 'video', 'attribute', '人声'),
  ('off', 'Off Vocal', 'video', 'attribute', '人声'),
  ('vocal-unmarked', '未标注Vocal', 'video', 'attribute', '人声'),
  ('live', 'LIVE', 'video', 'attribute', '视频类型')
on conflict (id) do nothing;

create table if not exists songs (
  id text primary key,
  title text not null,
  artist text not null default '',
  aliases text[] not null default '{}',
  group_id text,
  note text not null default '',
  review text not null default 'unreviewed' check (review in ('unreviewed', 'reviewed', 'rejected')),
  external_ref text unique,
  created_by text,
  reviewed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists songs_title on songs (lower(title));
create index if not exists songs_group on songs (group_id) where group_id is not null;

create table if not exists videos (
  id text primary key,
  bvid text not null,
  page integer not null default 1 check (page >= 1),
  song_id text references songs(id) on delete set null,
  title text not null,
  part_title text not null default '',
  uploader_name text not null default '',
  uploader_mid bigint,
  duration_sec integer,
  priority real not null default 0,
  review text not null default 'unreviewed' check (review in ('unreviewed', 'reviewed', 'rejected')),
  available boolean not null default true,
  checked_at timestamptz,
  unavailable_reason text,
  source text not null,
  note text not null default '',
  created_by text,
  reviewed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bvid, page)
);
create index if not exists videos_song on videos (song_id);
create index if not exists videos_review on videos (review);
create index if not exists videos_checked on videos (checked_at nulls first);

create table if not exists song_tags (
  song_id text not null references songs(id) on delete cascade,
  tag_id text not null references tags(id) on delete cascade,
  primary key (song_id, tag_id)
);
create table if not exists video_tags (
  video_id text not null references videos(id) on delete cascade,
  tag_id text not null references tags(id) on delete cascade,
  primary key (video_id, tag_id)
);

-- 订阅：定期扫描 UP 主投稿 / 合集 / 列表 / 收藏夹，或一个持续追加分 P 的视频，
-- 新视频（分 P）走收录流水线（docs/redesign.md §6）
create table if not exists subscriptions (
  id text primary key,
  kind text not null,
  target text not null,
  name text not null default '',
  enabled boolean not null default true,
  interval_hours integer not null default 24 check (interval_hours between 1 and 720),
  -- 只收标题含卡拉 OK 关键词的视频（UP 主默认开，合集 / 收藏夹默认关）
  keyword_filter boolean not null default true,
  -- 第一次完整扫描是否完成；之后按最新在前的来源只读到没有新视频为止
  cursor jsonb not null default '{}',
  running_since timestamptz,
  last_run_at timestamptz,
  last_result jsonb,
  last_error text,
  created_at timestamptz not null default now(),
  unique (kind, target)
);
alter table subscriptions drop constraint if exists subscriptions_kind_check;
alter table subscriptions add constraint subscriptions_kind_check
  check (kind in ('uploader', 'season', 'series', 'favorite', 'video'));

-- 站点设置与后台任务状态（键值，见 modules/subscriptions/settings.ts）
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- 后台任务与收录的运行记录，状态页「最近动态」读它（见 modules/status/runs.ts），保留 90 天
create table if not exists task_runs (
  id bigserial primary key,
  kind text not null check (kind in ('subscription', 'availability', 'submission')),
  -- 订阅编号 / 提交人编号；失效检查为空
  subject text,
  -- 订阅名 / 提交人用户名 / 「失效检查」
  label text not null,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  progress jsonb not null default '{}',
  -- 本次收录（失效检查为状态有变化）的资源，最多记 500 个
  video_ids text[] not null default '{}',
  error text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists task_runs_started on task_runs (started_at desc);
-- job：外部工作程序（企划导入等）领走执行的任务，见 worker_jobs
alter table task_runs drop constraint if exists task_runs_kind_check;
alter table task_runs add constraint task_runs_kind_check
  check (kind in ('subscription', 'availability', 'submission', 'job'));

-- API Key：一个 Key 就是一个外部工作程序（企划导入等），权限等同管理员；只存哈希，明文只在生成时显示一次
create table if not exists api_keys (
  id text primary key,
  name text not null,
  key_hash text not null unique,
  created_by text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- 外部工作程序就是 API Key：心跳记在 Key 上（一个 Key 对应一个导入程序，见 api_keys）
drop table if exists workers;
alter table api_keys add column if not exists version text not null default '';
alter table api_keys add column if not exists capabilities text[] not null default '{}';
alter table api_keys add column if not exists last_seen_at timestamptz;

-- 交给外部工作程序的任务（docs/importer.md §4.2）：本站建任务，工作程序来领、报进度、报结束
create table if not exists worker_jobs (
  id bigserial primary key,
  kind text not null,
  label text not null,
  params jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  requested_by text not null,
  -- 领走它的工作程序（API Key 编号）
  worker text,
  attempts integer not null default 0,
  run_id bigint,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  heartbeat_at timestamptz,
  finished_at timestamptz
);
create index if not exists worker_jobs_queue on worker_jobs (created_at) where status in ('queued', 'running');

-- 企划导入（docs/importer.md §4.3、§4.4）：每个企划的采集计划
create table if not exists import_sources (
  id text primary key,
  name text not null,
  enabled boolean not null default false,
  interval_hours integer not null default 168 check (interval_hours between 1 and 8760),
  auto_import boolean not null default false,
  last_requested_at timestamptz
);
insert into import_sources (id, name) values
  ('lovelive', 'LoveLive!'),
  ('imas', '偶像大师'),
  ('bandori', 'BanG Dream!')
on conflict (id) do nothing;

-- 导入程序交来的一次采集结果：只存其中还没导入过的新歌，等确认后导入
create table if not exists import_catalogs (
  id bigserial primary key,
  source text not null references import_sources(id) on delete cascade,
  job_id bigint,
  total integer not null,
  songs jsonb not null,
  reviews jsonb not null default '[]',
  failures jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'imported', 'discarded', 'superseded')),
  result jsonb,
  received_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text
);
create index if not exists import_catalogs_source on import_catalogs (source, received_at desc);

-- 用户对资源的报错，与审核状态无关；管理员处理后标为已解决（resolved）或忽略（ignored）
create table if not exists reports (
  id bigserial primary key,
  video_id text not null references videos(id) on delete cascade,
  kind text not null check (kind in ('wrong_song', 'dead_link', 'wrong_tag', 'other')),
  note text not null default '',
  reporter text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table reports add column if not exists resolution text check (resolution in ('resolved', 'ignored'));
alter table reports add column if not exists resolved_by text;
create index if not exists reports_open on reports (video_id) where resolved_at is null;

-- 每次写入一条；before / after 为整条记录（含 tagIds），可据此撤回
create table if not exists audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null check (action in ('create', 'update', 'delete', 'revert')),
  entity text not null check (entity in ('song', 'video', 'tag')),
  entity_id text not null,
  before jsonb,
  after jsonb,
  reverts bigint references audit_log(id)
);
create index if not exists audit_log_entity on audit_log (entity, entity_id, id desc);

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
  song_id text not null,
  video_id text not null,
  primary key (profile_id, song_id)
);
-- 旧库的列名是 track_id
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_name = 'user_resource_preferences' and column_name = 'track_id') then
    alter table user_resource_preferences rename column track_id to song_id;
  end if;
end $$;

-- 点歌
-- 批量点歌改为网页分批直接提交（docs/redesign.md §9），不再有服务端队列
drop table if exists ktv_batches;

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
