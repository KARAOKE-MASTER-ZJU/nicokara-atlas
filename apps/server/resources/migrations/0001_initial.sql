-- 空库从这份基线开始，服务和离线测试按编号执行同一目录下的 SQL。
-- 首次上线前可以修改基线并重建开发库。上线后只追加新文件，已执行的文件保留原名和内容。

create table schema_migrations (
  version integer primary key check (version > 0),
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now()
);

-- 曲库（见 docs/redesign.md §3）
-- 与网页一样先做 NFKC，再去首尾空白、转小写。NFKC 后，JS trim 的空白只剩下方这些字符。
-- ICU 根区域在 PostgreSQL 16 上也可用，转小写不受数据库默认语言影响。
create function category_name_key(label text) returns text
  language sql immutable strict parallel safe
  return lower(btrim(normalize(label, NFKC), U&' \0009\000A\000B\000C\000D\1680\2028\2029\FEFF')
    collate pg_catalog."und-x-icu");

-- 分类：给歌曲用的挑歌维度（企划等），可以有上下级。资源没有标签：人声是 videos.vocal，
-- UP 主在 uploaders，LIVE 之类写进 keywords
create table categories (
  id text primary key check (starts_with(id, 'c_')),
  name text not null,
  -- 同一批编辑可以交换两个分类的名字，提交时两个名字必须各有归属。
  name_key text generated always as (category_name_key(name)) stored,
  constraint categories_name_unique unique (name_key) deferrable initially deferred,
  aliases text[] not null default '{}',
  -- 上级分类，最多一个（整体是一棵树，写入时检查不能成环）；删除分类时连同整棵子树一起删
  parent_id text references categories(id) on delete cascade,
  -- 同一个上级下的位置，越小越靠前，相同时按 id。新建和换上级时排到那一层最后，
  -- 同一层调顺序用 category.reorder（整层重新编号，只记一条日志）
  position integer not null default 0,
  updated_at timestamptz not null default now()
);
create index categories_parent on categories (parent_id) where parent_id is not null;

create table songs (
  id text primary key check (starts_with(id, 's_')),
  title text not null,
  artists text[] not null default '{}',
  -- 别名：歌的其他叫法（译名、各服曲名），自动匹配和搜索都用；导入程序会写入
  aliases text[] not null default '{}',
  -- 关键词：作品名、类型（如 gal）等，只用于搜索，不参与自动匹配
  keywords text[] not null default '{}',
  group_id text,
  note text not null default '',
  -- active 正常，excluded 已排除（不显示，资源也不能挂在上面）
  status text not null default 'active' check (status in ('active', 'excluded')),
  external_ref text unique,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index songs_title on songs (lower(title));
create index songs_group on songs (group_id) where group_id is not null;

create table videos (
  id text primary key check (starts_with(id, 'v_')),
  bvid text not null,
  page integer not null default 1 check (page >= 1),
  -- cid 标识分 P，page 记录它最近一次在视频里的位置
  cid bigint not null check (cid > 0),
  song_id text references songs(id) on delete set null,
  title text not null,
  part_title text not null default '',
  -- UP 主的 B 站编号；名字在 uploaders 表里
  uploader_mid bigint,
  duration_sec integer,
  priority real not null default 0,
  -- 审核状态。pending：不太像卡拉 OK，等人确认，确认前不显示（docs/redesign.md §4）；
  -- unreviewed 机器收录待确认；reviewed 已审核；rejected 已排除。reviewed_by 记最后改它的人
  status text not null default 'unreviewed' check (status in ('pending', 'unreviewed', 'reviewed', 'rejected')),
  -- 人声：on / off，unknown 还没判断（收录时按标题判断，判断不了的交给人声检测或人）
  vocal text not null default 'unknown' check (vocal in ('on', 'off', 'unknown')),
  available boolean not null default true,
  checked_at timestamptz,
  unavailable_reason text,
  -- manual 网页手动新建；submission 网页提交链接；subscription:<订阅编号> 订阅扫描；legacy 旧库回灌
  source text not null check (source in ('manual', 'submission', 'legacy') or source like 'subscription:%'),
  -- 收录时读到的 B 站视频标签，原样保存，参与搜索
  source_tags text[] not null default '{}',
  -- 关键词：LIVE、整活、和声版等，只用于搜索
  keywords text[] not null default '{}',
  note text not null default '',
  created_by text,
  reviewed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bvid, cid)
);
create index videos_song on videos (song_id);
create index videos_status on videos (status);
create index videos_checked on videos (checked_at nulls first);

-- UP 主：B 站编号 → 显示名。收录时没有就新建，有就用读到的名字更新（空名字不覆盖）；
-- 名字只来自 B 站，不能手动修改。资源只存 uploader_mid，不建外键，没有记录时网页显示「UID 编号」
create table uploaders (
  mid bigint primary key,
  name text not null default '',
  updated_at timestamptz not null default now()
);

create table song_categories (
  song_id text not null references songs(id) on delete cascade,
  category_id text not null references categories(id) on delete cascade,
  primary key (song_id, category_id)
);
create index song_categories_category on song_categories (category_id);

-- 订阅：定期扫描 UP 主投稿 / 合集 / 列表 / 收藏夹，或一个持续追加分 P 的视频，
-- 新视频（分 P）走收录流水线（docs/redesign.md §6）
create table subscriptions (
  id text primary key,
  kind text not null check (kind in ('uploader', 'season', 'series', 'favorite', 'video')),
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

-- 站点设置与后台任务状态（键值，见 modules/subscriptions/settings.ts）
create table app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- 后台任务与收录的运行记录，状态页「最近动态」读它（见 modules/status/runs.ts），保留 90 天
create table task_runs (
  id bigserial primary key,
  -- job：外部工作程序（企划导入等）领走执行的任务，见 worker_jobs
  kind text not null check (kind in ('subscription', 'availability', 'submission', 'job')),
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
create index task_runs_started on task_runs (started_at desc);

-- API Key：一个 Key 就是一个外部工作程序（企划导入、人声检测等），也是一个操作者（docs/importer.md §4.1）；
-- 只存哈希，明文只在生成时显示一次。scopes 是授予它的权限名（import、vocal、collect、review），每项允许什么见 modules/keys/permissions.ts
create table api_keys (
  id text primary key,
  name text not null,
  key_hash text not null unique,
  created_by text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  scopes text[] not null,
  -- 工作程序心跳时报的版本号、能做的任务种类，与最近一次心跳
  version text not null default '',
  capabilities text[] not null default '{}',
  last_seen_at timestamptz
);

-- 交给外部工作程序的任务（docs/importer.md §4.2）：本站建任务，工作程序来领、报进度、报结束
create table worker_jobs (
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
create index worker_jobs_queue on worker_jobs (created_at) where status in ('queued', 'running');

-- 企划导入（docs/importer.md §4.3、§4.4）：每个企划的采集计划
create table import_sources (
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
  ('bandori', 'BanG Dream!');

-- 导入程序交来的一次采集结果：只存其中还没导入过的新歌，等确认后导入
create table import_catalogs (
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
create index import_catalogs_source on import_catalogs (source, received_at desc);

-- 每个 API Key 一块自己的存储（modules/keys/storage.ts）：外挂的工作程序存自己的状态，本站只存不看
create table key_storage (
  key_id text not null references api_keys(id) on delete cascade,
  name text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (key_id, name)
);

-- 用户对资源的报错，与审核状态无关；管理员处理后标为已解决（resolved）或忽略（ignored）
create table reports (
  id bigserial primary key,
  video_id text not null references videos(id) on delete cascade,
  kind text not null check (kind in ('wrong_song', 'dead_link', 'wrong_vocal', 'other')),
  note text not null default '',
  reporter text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text check (resolution in ('resolved', 'ignored')),
  resolved_by text
);
create index reports_open on reports (video_id) where resolved_at is null;

-- 管理员每次执行撤回留下一个批次，包括全部跳过的批次。
create table audit_revert_batches (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null
);

-- 每次写入一条；before / after 为整条记录（歌曲含 categoryIds），可据此撤回
create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  -- reorder：一层分类的顺序（entity_id 是上级，顶层为空字符串），before / after 是 { parentId, positions }
  action text not null check (action in ('create', 'update', 'delete', 'revert', 'reorder')),
  entity text not null check (entity in ('song', 'video', 'category')),
  entity_id text not null,
  before jsonb,
  after jsonb,
  reverts bigint references audit_log(id),
  revert_batch_id bigint references audit_revert_batches(id)
);
create index audit_log_entity on audit_log (entity, entity_id, id desc);
-- 状态页按时间统计近 24 小时谁改了多少
create index audit_log_at on audit_log (at);

-- 一条原日志可以分几批撤回。分类操作只记整条结果，field 留空。
create table audit_revert_fields (
  batch_id bigint not null references audit_revert_batches(id),
  audit_id bigint not null references audit_log(id),
  field text,
  outcome text not null check (outcome in ('applied','skipped','alreadyReverted','unsupported')),
  detail jsonb not null,
  reverse_id bigint references audit_log(id),
  check ((field is null) = (outcome = 'unsupported')),
  check ((reverse_id is not null) = (outcome in ('applied','alreadyReverted'))),
  unique nulls not distinct (batch_id, audit_id, field)
);
create unique index audit_revert_applied on audit_revert_fields(audit_id, field) where outcome='applied';
create index audit_revert_history on audit_revert_fields(audit_id, batch_id);

-- 账户
create table profiles (
  id uuid primary key,
  username text not null,
  created_at timestamptz not null default now(),
  password_hash text,
  must_change_password boolean not null default true,
  -- 用户分级（user | trusted | admin）：user 只能补充曲库，trusted 另外能整理（排除、删除、改曲名演唱者、整理分类），admin 另外能管理站点，
  -- 见 modules/catalog/model.ts 的 canCurate、canManage
  role text not null default 'user' check (role in ('user', 'trusted', 'admin')),
  -- 管理员停用的账号：不能登录，已有会话失效
  disabled boolean not null default false
);
create unique index profiles_username_unique on profiles (lower(username));
create table user_sessions (
  token_hash text primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null
);
-- 解绑只结束这段绑定，当前账号和 UID 各自只能有一条生效的记录。
create table bilibili_bindings (
  id bigint generated always as identity primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  mid bigint not null check (mid > 0),
  name text not null,
  bound_at timestamptz not null default statement_timestamp(),
  unbound_at timestamptz
);
create unique index bilibili_bindings_current_profile on bilibili_bindings(profile_id) where unbound_at is null;
create unique index bilibili_bindings_current_mid on bilibili_bindings(mid) where unbound_at is null;
-- 停用按账号查历次绑定，领码和验证按 UID 查绑过它的停用账号。
create index bilibili_bindings_profile_history on bilibili_bindings(profile_id, mid);
create index bilibili_bindings_mid_history on bilibili_bindings(mid, profile_id);
-- 收藏歌曲或某个资源，同一账号对同一目标只有一条收藏。
create table user_favorites (
  profile_id uuid not null references profiles(id) on delete cascade,
  id bigint generated always as identity,
  song_id text references songs(id) on delete cascade,
  video_id text references videos(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (profile_id, id),
  check (num_nonnulls(song_id, video_id) = 1),
  unique (song_id, profile_id),
  unique (video_id, profile_id)
);
create table user_favorite_collections (
  profile_id uuid not null references profiles(id) on delete cascade,
  id text not null,
  name text not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, id)
);
create table user_favorite_collection_items (
  profile_id uuid not null,
  collection_id text not null,
  favorite_id bigint not null,
  position integer not null check (position >= 0),
  primary key (profile_id, favorite_id, collection_id),
  foreign key (profile_id, collection_id) references user_favorite_collections(profile_id, id) on delete cascade,
  foreign key (profile_id, favorite_id) references user_favorites(profile_id, id) on delete cascade,
  -- 允许同一事务交换两个成员的位置。
  unique (profile_id, collection_id, position) deferrable initially deferred
);
create table user_resource_preferences (
  profile_id uuid not null references profiles(id) on delete cascade,
  song_id text not null references songs(id) on delete cascade,
  video_id text not null references videos(id) on delete cascade,
  primary key (profile_id, song_id)
);
create index user_resource_preferences_song on user_resource_preferences (song_id);
create index user_resource_preferences_video on user_resource_preferences (video_id);

-- B 站搜索限速状态与请求缓存
create table search_runtime_state (
  id text primary key,
  data jsonb not null
);
create table search_request_cache (
  key text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
