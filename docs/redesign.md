# 重构设计：核心站点 + 外部采集

状态：已实施（2026-12-03 起草，2026-12-07 第 1–6 步与之后的几批都已完成，待上线，见 §13）。本文定下数据结构、审核模型、接口边界和实施顺序；§12 记录实施时的调整，以 §12 为准。

## 1. 目标

网站只做三件事：**查歌、收藏、点歌**，外加一条通用的资源收录流水线。曲库理论上歌越多越好，因此采用「先上线、后审核」：新资源立即可搜，带「未审核」标记，由管理员（以后加上受信任用户）事后巡查。

不再做的事：

- 三个企划（LoveLive! / BanG Dream! / IDOL M@STER）的目录采集与合并，移到外部项目。
- 按歌名批量搜 B 站、批量导入核对、通用任务中心。
- 人声检测模型（PANNs）。
- 浏览器端整份曲库编辑、本机版本历史、增量同步与逐字段冲突处理。
- 继承旧曲库数据。旧数据逐步打补丁积累了大量错误，新版从空库开始，见 §10。

## 2. 边界

分界原则：**通用的 B 站资源维护在本后端，特定企划的歌曲目录在外部。**

| 能力                                | 位置     | 说明                                |
| ----------------------------------- | -------- | ----------------------------------- |
| 检索、筛选、收藏、点歌、账户        | 本项目   | 核心                                |
| 曲库逐条编辑、审核、操作日志与回退  | 本项目   |                                     |
| 资源提交（BV 号 / 分 P / 合集链接） | 本项目   | 所有来源的唯一写入口，见 §5         |
| 订阅：UP 主投稿 / 合集 / 收藏夹     | 本项目   | 低频定时，结果走提交流水线，见 §6   |
| 资源失效检查                        | 本项目   | 低频轮转，见 §6                     |
| 单曲「重新检索」                    | 本项目   | 同步搜索、人工勾选，走提交流水线    |
| 三个企划的歌曲目录、缺轴清单        | 外部项目 | 通过 API 按 `external_ref` 写入歌曲 |
| karalive / bilikara 作为收录来源    | 以后     | 只是提交接口多两个调用方            |
| AI 辅助识别                         | 以后     | 不在本次范围                        |

外部项目与本项目之间只有 HTTP + API Key，互不依赖代码。

## 3. 数据模型

### 3.1 歌曲：曲名 + 演唱者 一条

基本单位是 **歌曲条目 = 曲名 + 演唱者**，去掉原来的「歌曲 → 演唱版本」两层。原唱和翻唱是两个独立条目，各自挂资源、各算各的收录状态（例：`ALIVE – ClariS` 与 `ALIVE – Morfonica`）。同一首歌的不同演唱可以用 `group_id` 串起来，仅用于「看到一个顺带看到另一个」，**不共享资源，也不参与自动匹配**。

```sql
create table songs (
  id            text primary key,          -- s_ 前缀 + 随机串，与视频 id 不重名
  title         text not null,
  artist        text not null default '',  -- 署名原文，用于显示和匹配
  aliases       text[] not null default '{}', -- 别名：歌的其他叫法（译名、各服曲名），自动匹配和搜索都用
  keywords      text[] not null default '{}', -- 关键词：作品名、类型（如 gal）等，只用于搜索，不参与自动匹配
  group_id      text,                      -- 同曲组，可空
  note          text not null default '',
  status        text not null default 'active', -- active | excluded（已排除：不显示，资源不能挂在上面）
  external_ref  text unique,               -- 外部来源编号，如 llfans:123，可空
  created_by    text,                      -- actor，见 §7
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index on songs (lower(title));
```

### 3.2 视频资源

一条记录对应一个 `BV号 + 分P`。`song_id` 为空即「未归类」。

```sql
create table videos (
  id             text primary key,         -- v_ 前缀 + 随机串
  bvid           text not null,
  page           int  not null default 1,
  song_id        text references songs(id) on delete set null,
  title          text not null,            -- 视频标题
  part_title     text not null default '', -- 分 P 标题
  uploader_mid   bigint,                   -- UP 主的 B 站编号，名字在 uploaders 表（§3.4）
  duration_sec   int,
  priority       real not null default 0,   -- 排序权重，沿用现有播放量等权重算法
  status         text not null default 'unreviewed', -- pending | unreviewed | reviewed | rejected（审核状态）
  vocal          text not null default 'unknown',    -- on | off | unknown（人声，字段不是标签）
  match          text,                     -- auto | manual | null
  available      boolean not null default true,
  checked_at     timestamptz,
  unavailable_reason text,
  source         text not null,            -- manual | submission | subscription:<id> | legacy（check 约束）
  source_tags    text[] not null default '{}', -- 收录时读到的 B 站视频标签，参与搜索
  keywords       text[] not null default '{}', -- 关键词：LIVE、整活、和声版等，只用于搜索
  note           text not null default '',
  created_by     text,
  reviewed_by    text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (bvid, page)
);
create index on videos (song_id);
create index on videos (status);
```

`url` 不入库，由 `bvid + page` 生成。

### 3.3 分类

2026-12-08 起标签改成分类（重构第 6 步的 6a）：分类只给歌曲用，是「挑歌」的维度（企划、企划下的系列等），可以有上下级。

```sql
create table categories (
  id          text primary key,          -- c_ 前缀 + 随机串
  name        text not null,
  aliases     text[] not null default '{}',
  parent_id   text references categories(id) on delete cascade, -- 上级；为空是顶层
  position    integer not null default 0, -- 同一个上级下的位置，越小越靠前，相同时按 id
  updated_at  timestamptz not null default now()
);
create table song_categories (song_id text references songs(id) on delete cascade, category_id text references categories(id) on delete cascade, primary key (song_id, category_id));
```

- **一棵树**：每个分类最多一个上级。设上级时沿上级链往上查，上级不存在（`CATEGORY_MISSING`）、是自己或自己的下级（`CATEGORY_CYCLE`）都返回 400。
- **歌挂到路径上的每一层**：如「偶像大师 › シンデレラガールズ」下的歌同时挂这两个分类，选上级就能看到全部下级的歌，不用在读的时候展开树。网页上给歌加分类时一并加上它的全部上级（编辑模式的分类选择器、把分类拖到歌曲卡片上、多选后拖、「新建歌曲」里勾选都是），之后每个都可以单独去掉，保存的就是最后勾着的。
- **删除分类**（2026-12-09 改）：连同它的整棵子树（全部下级）一起删，这些分类也都从歌上摘掉；服务器和网页同一条规则。只有被删的那个分类记一条操作日志，里面记下原来挂在哪些歌上，以及每个下级（名字、别名、上级、位置）和它挂在哪些歌上；撤回这一条就恢复整棵子树和全部挂载（期间删掉的歌不再挂），下级不用单独撤回。外键是 `on delete cascade`，撤回所需的子树快照由 `modules/catalog/changes.ts` 在删除前记下。网页上同一次保存里删了上级又删下级时，只提交最上面那个；删除前已挪出去的下级照常保留。
- **顺序**（2026-12-09 改，参照 Discord 频道的 `position`）：同一个上级下按 `position` 排，相同时按 id（按字节比较），不再按名字排，也没有「没排序」的状态。新建分类和换上级（`category.update` 改 `parentId`、合并时挪过去的下级）都由服务器排到那一层最后，接口不接受直接写 `position`。同一层调顺序用 `category.reorder {parentId, ids}`：`ids` 按给出的顺序排在最前，这一层其余的分类按原来的顺序跟在后面，整层重新编号；只调顺序不换上级，`ids` 里不在这一层的返回 `CATEGORY_LEVEL`。一次调顺序只记一条操作日志（`action` 为 `reorder`，`entity_id` 是上级，顶层为空字符串，`/api/audit?entity=category&id=` 可查），不刷新各分类的 `updatedAt`；撤回时这一层里仍在的分类回到原来的位置，要求它们之后没再动过。网页保存时按「新建、换上级排到最后」推出每一层提交后的顺序，和草稿不一样的层才补一条 `category.reorder`。
- **没有内置分类**，也没有分区（scope / kind / 侧栏分组都去掉了）。演唱者只是歌曲的 `artist` 文字，不再有歌手标签；资源没有分类：人声是 `vocal` 字段，UP 主在 `uploaders` 表，LIVE 之类写进资源的 `keywords`。
- 分类不构成歌曲的唯一归属：一首歌可以挂多个分类（跨企划），也可以一个都没有。
- 网页（6b，2026-12-09）：网页内部直接用分类（`Song.categoryIds`、带 `parentId` / `position` 的分类），不再有标签和「派生标签」。

#### 网页侧栏与筛选（6b）

- **按维度分页**：「分类」「属性」「UP主」三页。筛选项都按数据现算、不写库（`domain/catalog/facets.ts`），id 带种类前缀：`category:<分类 id>`、`vocal:on|off|unknown`（资源的 `vocal`）、`status:<审核状态>`、`uploader:<编号>`（资源的 `uploaderMid`，名字取 UP 主表）、`unrecorded`（歌曲没有可用资源；未挂歌的资源卡片不算）。「属性」页分人声、审核状态、收录状态三组。
- **分类是一棵树**：下级缩进在上级下面，同级按 `position` 排、相同时按 id；上级缺失或数据成环的分类当作顶层。有下级的行可以折叠，折叠状态只在面板里（默认全部展开、刷新后复原），搜索筛选项时总是展开。有要列出的下级时上级总是列出（数字可能是 0）。
- **组合规则**：每个已选分类各成一组，都要满足（交集）；人声、审核状态、收录状态、UP 主各是一组，组内任选其一（并集），组与组之间都要满足。选上级分类不会自动包含下级（歌加分类时本来就带上了上级）。分类和「未收录」看歌曲，其余看资源：歌曲满足歌曲层面的组后，只列出满足资源层面各组的资源。
- **数字**：每项的「曲目 / 资源」按去掉它自己所在的组之后的筛选结果计，已选的项不会因为交集为 0 而消失。曲库里有的项总是列出，选了别的项后交集为 0 的也留在原位、显示 0 且不可选，免得列表跳动；曲库里没有的项不列出（已选的总是列出），编辑模式列出全部。
- **已选项**只在页面里，不写进网址或本机存储；曲库变化（保存、删除或合并分类）后不认识的已选项直接去掉，合并的换成合并进去的分类。
- **编辑模式**：侧栏顶部新建分类（建在顶层）；铅笔按钮打开分类编辑：改名（同一层不能重名）、别名、上级（选项去掉自己和自己的下级，另有「顶层」；服务器仍会用 `CATEGORY_CYCLE` 拒绝成环，原文显示）、合并到另一个分类（歌曲改挂，名字和别名变成对方的别名，下级移过去），以及删除（连同全部下级，确认时写明一共删几个分类、涉及几首歌）。拖动分类行移动：放到某一行的上沿 = 和它同一层、排在它前面，下沿 = 排在它后面（展开着的上级下沿算放进去），中间 = 放进它里面做下级、排在最后（收起的上级会展开），放到分组空白处 = 顶层最后；放到自己或自己的下级上没有落点。编辑框里只改上级，换上级时排到新一层最后，顺序靠拖动调。分类拖到歌曲卡片上是加分类（连同上级），人声拖到歌曲或资源上是改资源的 `vocal`；有多选时作用于全部选中项。多选工具栏「移除分类」只去掉勾选的分类。资源行没有分类，人声在资源的编辑控件里改。

### 3.4 UP 主

```sql
create table uploaders (
  mid        bigint primary key,      -- B 站编号
  name       text not null default '',
  updated_at timestamptz not null default now()
);
```

UP 主不是标签（2026-12-08 改）：资源只存 `uploader_mid`，名字统一放这张表，不建外键，没有记录时网页显示「UID 编号」。收录读到视频详情时登记：没有就新建，已有且读到的名字非空、和现在不同时更新（UP 主改名后发下一个视频就跟着变），不写操作日志。名字只来自 B 站，不能手动修改，也不能手动新建或删除。`GET /api/library` 一并返回 `uploaders`。网页侧栏「UP主」页的筛选项按资源的 `uploaderMid` 现算（id `uploader:<编号>`），名字取这张表（§3.3 的「网页侧栏与筛选」）。

### 3.4 订阅、日志、举报、API Key

```sql
create table subscriptions (
  id           text primary key,
  kind         text not null,          -- uploader | season | series | favlist
  target_id    text not null,
  name         text not null default '',
  enabled      boolean not null default true,
  interval_hours int not null default 24,
  cursor       jsonb,                  -- 增量游标（上次看到的最新 BV / 发布时间）
  last_run_at  timestamptz,
  last_result  jsonb,                  -- 新增/重复/跳过计数
  last_error   text,
  unique (kind, target_id)
);

create table audit_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      text not null,
  action     text not null,            -- create | update | delete | review | revert
  entity     text not null,            -- song | video | category
  entity_id  text not null,
  before     jsonb,
  after      jsonb
);
create index on audit_log (entity, entity_id);

create table reports (
  id         bigserial primary key,
  video_id   text references videos(id) on delete cascade,
  kind       text not null,            -- wrong_song | dead_link | wrong_vocal | other
  note       text not null default '',
  reporter   text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table api_keys (
  id         text primary key,
  name       text not null,            -- 一个 Key 就是一个工作程序，见 importer.md §4.1
  key_hash   text not null,
  scopes     text[] not null,          -- 权限：import | vocal，定义在 modules/keys/permissions.ts
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
```

### 3.5 沿用的表

`profiles`、`user_sessions`、`admins`、`admin_sessions`、`user_favorites`、`user_favorite_collections`、`user_resource_preferences`、`account_activity` 结构沿用，数据清空。

- 收藏的 `item_id` 可以是歌曲 id，也可以是未挂歌的视频 id（靠 `s_` / `v_` 前缀区分）。
- `profiles` 现在就加 `role text not null default 'user'`（user | trusted | admin），先不用；账户合并（`admins` 并入 `profiles`）在分级时再做。

## 4. 审核与可见性

**审核只用来确认机器的判断。** 人做的操作（手动添加、编辑模式里的修改、新建歌曲）默认是对的，直接生效；出了问题靠报错修正、靠操作日志回退，滥用靠登录与频率限制（以后视情况接 Google / GitHub 登录）兜底。机器产出的才写成未审核，等人确认：

| 来源                                                                                                       | 写入时                               |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 订阅扫描收录的资源（关键词过滤、自动关联、自动标人声都是机器判断）                                         | 未审核；不像卡拉 OK 的待确认（见下） |
| 登录用户手动添加的资源（链接是人挑的；自动关联只在曲名与演唱者唯一对上时发生，没对上的显示「未关联歌曲」） | 已审核                               |
| 编辑模式里的修改、新建的歌                                                                                 | 直接生效                             |
| 企划导入的歌（来自人整理的数据库，导入前在预览里确认过）                                                   | 已审核                               |

| 资源 `status` | 前台能否搜到 | 显示                                                      |
| ------------- | ------------ | --------------------------------------------------------- |
| `pending`     | 不能         | 待入库：不太像卡拉 OK，等人确认，只在审核页出现（仅资源） |
| `unreviewed`  | 能           | 带「未审核」标记，同一首歌内排在已审核资源之后            |
| `reviewed`    | 能           | 正常                                                      |
| `rejected`    | 不能         | 只在管理视图出现                                          |

歌曲没有审核：`status` 只有 `active`（正常）和 `excluded`（已排除，不显示，资源不能挂在上面），导入和人新建的歌都是 `active`；文件夹建得对不对，在企划导入的目录确认和资源审核里把关。（2026-12-08：原来歌曲和资源共用 `review` 字段，改成各自的 `status`。）

**审核要确认三件事**：资源是不是这首歌的、是不是卡拉 OK 视频、On / Off Vocal。前一件和后一件可以先显示、以后修正；「是不是卡拉 OK」错了会把无关视频（AMV、翻唱、生活视频）直接放进曲库，所以在显示前先拦一道：机器收录时，标题、分 P 标题或 B 站视频标签里有卡拉 OK 关键词（`KARAOKE_KEYWORDS`，与订阅过滤、网页搜索共用），且时长在 20 秒到 10 分钟之间，才写成未审核；否则写成待入库（`packages/shared/src/rules/karaoke.ts`）。关联到了歌不算数。人手动添加的不经过这道判断；已在待确认里的分 P 被人手动添加同一链接时，直接放进曲库（写成已审核，任何登录用户都可以，只限收录这条路径）。

`available = false` 的资源照常返回，由网页标为「资源不可用」且不计入可用资源数、不参与点歌。

- **未挂歌的资源**（`song_id` 为空）不做特殊分组，和歌曲一样参与搜索与筛选，显示为一张以视频标题为名的卡片。
- 筛选：选了分类，没有这些分类的歌和未挂歌的资源自然不出现；选资源层面的筛选项（UP 主、人声），未挂歌的资源照常参与。
- 搜索：关键词可以同时命中文字（曲名、演唱者、别名、歌曲与资源的关键词、视频标题）和**分类名 / 分类别名**，例如「Palette 偶像大师」里的「偶像大师」按分类理解。具体的搜索排序与意图解析不在本次重构范围，但数据和接口要保证搜索能拿到每首歌的完整分类（`/api/library` 已包含）。
- 前台筛选增加「审核状态」，默认全部，可切「只看已审核」。
- 每个资源有「报错」按钮：写入 `reports`，不改变审核状态；管理员处理后标为已解决或忽略（见第 3 步之后的调整）。
- 审核页（登录用户）：待入库、待审核（基本就是订阅收录的资源）、被报错、已排除四个分类。歌曲不设审核队列，只能排除；被排除的歌也列在「已排除」里，可以撤销。
- 所有写操作记进 `audit_log`，接口可以回退一条（把 `before` 写回，再记一条 `revert`）；网页上不做撤回界面，见 §12「审核放开与防捣乱」。

## 5. 收录流水线

`POST /api/submissions` 是所有资源进入曲库的唯一入口。网页手动导入、单曲重新检索、订阅、外部项目和以后的 karalive / bilikara 都走这里。

1. **解析输入**：BV / av 号、带 `?p=` 的视频链接、合集链接 → 若干个 `bvid`。
2. **拉取信息**：标题、UP 主、分 P 列表、时长、播放量等（`packages/bilibili` 的视频详情）。
3. **去重**：`(bvid, page)` 已存在的分 P 跳过，并在结果里返回已有记录。
4. **过滤**：只对订阅来源要求标题含卡拉 OK 关键词（沿用现有关键词规则），手动提交不过滤。
5. **提取曲名与演唱者**：从视频标题 / 分 P 标题提取（沿用 `search-rules` 里的提取规则）。
6. **匹配**：**曲名和演唱者都对上、且只对上一个条目**，才自动挂上（`match = auto`）。只有曲名、同名多条、演唱者对不上，一律不挂（`song_id` 为空），留给审核。不猜原唱 / 翻唱。
7. **自动标注**：标题关键词判断人声，写进资源的 `vocal` 字段（`on` / `off`，判断不了是 `unknown`）；UP 主登记到 `uploaders`（§3.4），不是标签。
8. **写入**：按 §4 的原则，登录用户手动提交的写成 `reviewed`，订阅扫描写成 `unreviewed`。不再接受请求里的审核状态字段。

返回每个分 P 的结果：`created`（含是否挂上歌曲）/ `exists` / `skipped`（附原因）。

现有 `resource-attribution`（约 600 行）只保留第 5、6 步需要的部分。

## 6. 订阅与失效检查

在服务进程内跑一个简单的定时循环（不需要独立 systemd 单元和任务队列）：

- **订阅**：每轮取到期且启用的订阅，按 `kind` 拉 UP 主投稿 / 合集 / 收藏夹列表，从游标处增量向后取，新 BV 交给 §5 流水线（`source = subscription:<id>`），更新 `cursor`、`last_result`、`last_error`。全局限速，一次只跑一个订阅。
- **失效检查**：每轮取 `checked_at` 最旧的一批视频，批量查询视频状态，失效的置 `available = false` 并写原因，**不删除**；恢复的置回 `true`。顺带刷新 `priority`。
- 管理端只有一张订阅列表：名称、类型、上次运行时间与结果、错误，加「立即扫描」按钮。

## 7. 权限

actor 统一记成字符串：`admin:<id>`、`user:<id>`、`key:<id>`、`system:subscription`。

| 角色    | 能做的事                                                                                                               | 现在 |
| ------- | ---------------------------------------------------------------------------------------------------------------------- | ---- |
| 游客    | 浏览、点歌                                                                                                             | 有   |
| 用户    | 收藏、报错、添加资源、新建歌曲、编辑曲库（直接生效，见 §4）；审核：通过、排除、撤销排除、处理报错                      | 有   |
| 管理员  | 另外：订阅、导入、API Key、失效检查设置、停用账号；不受改动条数限制                                                    | 有   |
| API Key | 一个 Key 就是一个工作程序，按勾选的用途（企划导入、人声检测）只能领、只能交那几种任务，改不了曲库，见 importer.md §4.1 | 有   |

数据从一开始记录 `created_by`、`reviewed_by`，出了问题可以按人查。防捣乱靠按账号限流、状态页的修改统计、停用账号与备份，见 §12「审核放开与防捣乱」；第三方登录以后视情况再加。

## 8. 接口

### 读

| 方法 | 路径           | 说明                                                                                                                                                           |
| ---- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET  | `/api/library` | 一次返回 `{version, songs, videos, categories, uploaders}`，前端本地筛选；`version` 取 `audit_log` 最大 id。不含 `rejected` 的记录，登录后加 `?all=1` 全部返回 |

### 曲库写（管理员；受信任用户以后）

| 方法                  | 路径                                     | 说明                                                                    |
| --------------------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| POST / PATCH / DELETE | `/api/songs`、`/api/songs/:id`           | 逐条增改删                                                              |
| PUT                   | ~~`/api/songs/by-ref/:ref`~~             | 没有做：企划导入改为交目录、本站新建（importer.md）                     |
| PATCH / DELETE        | `/api/videos/:id`                        | 改歌、改人声、改审核状态、改可用性、改关键词                            |
| POST / PATCH / DELETE | `/api/categories`、`/api/categories/:id` | 分类：名字、别名、上级；同层顺序用 `/api/changes` 的 `category.reorder` |
| POST                  | ~~`/api/review`~~                        | 没有做：审核状态随 `/api/changes` 一起改（§12 第 3 步）                 |
| GET                   | `/api/audit?entity=&id=`                 | 查看某条的历史                                                          |
| POST                  | `/api/audit/:id/revert`                  | 回退                                                                    |

### 收录

| 方法                        | 路径                         | 说明                                                          |
| --------------------------- | ---------------------------- | ------------------------------------------------------------- |
| POST                        | `/api/submissions`           | `{links: string[]}`，见 §5                                    |
| GET                         | `/api/bilibili/search?q=`    | 管理员单曲重新检索，同步返回候选，勾选后调 `/api/submissions` |
| POST                        | `/api/reports`               | `{videoId, kind, note}`，任何人                               |
| GET / POST / PATCH / DELETE | `/api/subscriptions[/:id]`   | 管理员                                                        |
| POST                        | `/api/subscriptions/:id/run` | 立即扫描                                                      |

### 保留

`/api/users/*`、`/api/admin/*`、`/api/favorites*`、`/api/favorite-collections`、`/api/resource-preferences`、`/api/ktv/*`、`/api/health`。

### 删除

`PUT/PATCH /api/library`、`/api/resource-jobs`、`/api/resource-checks`、`/api/import-reviews`、`/api/schedules`、`/api/vocal-jobs`。

## 9. 点歌

- 复制链接、karalive 单首点歌保留。
- 抽出「目标平台」接口（提交单首、查询房间），karalive 是第一个实现，以后 bilikara 加一个实现即可。
- 批量点歌：karalive 已提供 `POST /api/addSongs?roomId=`（`{songs}`，每批 1–20 首，按顺序追加；整批先校验，任一首不合法则整批不入队并返回 `index`；按歌曲 `id` 去重，已存在的放进 `skippedIds`）。本项目据此删掉服务端批量队列（`ktv_batches` 及批量执行器）：
  - 浏览器把选中的歌按 20 首一批，**顺序**调用本项目的薄转发 `POST /api/ktv/songs`，由它原样转给 karalive，前端显示进度。
  - 每首歌的 `id` 在提交前生成并存进 localStorage。中断或失败后用同一批 `id` 重试即可，已加入的会落进 `skippedIds`，不会重复点歌；因此不必依赖 `request-id`。
  - 返回 `index` 的整批失败：把该首标为失败，剩余的重新提交。
  - 关闭网页后，剩下的批次不再继续，重新打开后可以按保存的 `id` 续点。对点歌场景这已经够用。

## 10. 冷启动（不迁移）

旧曲库不继承，新版从空库开始：

- 新的建表 SQL 从零写，不保留旧表与兼容代码；`library_state`、`library_history`、`metadata_*`、各类任务表全部删除。
- 账户、收藏等数据同样清空（目前只有开发者自己在用）。
- **回灌**：一次性迁移脚本，不放进仓库（2026-12-07 写好，交给维护者在自己的服务器上跑完再换上线）。从旧备份或旧库的 `library_state` 只取 BV 号和分 P，直接调用收录流水线（不经 HTTP），旧的歌名、标签、归属一律不带，按新规则重新读详情、匹配、标人声，写成未审核（不像卡拉 OK 的待入库），来源 `legacy`。只收旧数据列出的分 P，每个视频读一次 B 站；已在库里的跳过，中断可重跑。应在三个企划导入之后、开订阅之前跑。

## 11. 删除清单（第 1 步）

后端（`apps/server/src`）：

- `modules/metadata/`（约 12,200 行）
- `modules/schedules/`、`workers/`
- `modules/vocal/`
- `modules/resources/` 中的 `queue/`、`search/` 批量部分、`checks/`、`imports/` 的队列与核对部分（解析与匹配挪到新流水线）
- `cli/` 下的修数据脚本
- 对应 `http/routes/`：`resources.ts`、`schedules.ts`、`vocal.ts`

其他：

- `scripts/metadata/`、`scripts/vocal-detect/`、`scripts/legacy/`
- `ops/ecs/systemd/metadata`、`nicokara-vocal.service`、`nicokara-scheduler.service`
- 相关测试与 `package.json` 脚本

前端（`apps/web/src`）：

- 任务中心（`features/tasks/`）、导入核对（`features/imports/`）、定时任务（`features/schedules/`）
- 本机版本历史、JSON 备份恢复、同名核对（`features/backup/`）
- 同步与冲突处理（`features/sync/`、`services/sync/`）
- `features/editing/` 改为逐条调接口（第 2 步）

删除前会在分支上生成逐文件清单供核对。

## 12. 实施记录

### 第 2 步（已完成）

与上文的差异和补充：

- **歌曲下还有资源时不能删除歌曲**（409 `SONG_HAS_VIDEOS`）。必须先把资源移走或删除，这样每条资源的历史都是完整的。网页删除整首歌时，会在同一批修改里先删资源、再删歌。
- **删除分类会连同整棵子树一起删、并从歌上摘掉**，只在被删的那个分类上记一条操作日志（含全部下级和挂载），撤回这一条就恢复整棵子树（§3.3）。
- **批量写入**：`POST /api/changes` 接收 `{changes: CatalogChange[]}`（类型见 `packages/shared/src/rules/catalog.ts`），在一个事务中执行，任何一条失败则整批不生效，错误带 `index`。按条的 `/api/songs`、`/api/videos`、`/api/categories` 是它的单条形式；`DELETE` 也带 JSON 请求体 `{expected}`。
- **乐观锁**：修改与删除可带 `expected`（读取时的 `updatedAt`），不一致返回 409 `STALE`。
- **编辑模式**：仍是在草稿上修改、可撤销、退出时保存；保存时比较草稿与原件，生成一批修改提交。本机版本历史、同步与逐字段冲突合并已删除；别人先改过同一条时整批不生效，提示刷新后重做。
- **操作历史**：`GET /api/audit?entity=&id=`、`POST /api/audit/:id/revert`。网页上还没有历史与撤回的界面。
- **本地隔离模式**只读浏览示例曲库 `apps/web/data/sample-library.json`（合成数据）。
- **推后到第 3 步**：API Key、`PUT /api/songs/by-ref/:ref`、`POST /api/review`、`reports`、`subscriptions` 表。
- `account_activity`、`library_state`、`library_history` 不再使用；旧库里的这几张表不会被自动删除。

### 第 3 步（已完成）

- **收录**：`POST /api/submissions` 每次最多 5 个视频（`{links, songId?}`），当场读详情、匹配、标注、写入，返回每个分 P 的结果（`created` / `exists` / `failed`），一个视频失败不影响其他。合集、收藏夹、UP 主链接先用 `POST /api/submissions/expand` 按页展开成 BV 号，由网页分批提交并显示进度，服务端不需要任务队列。
- **匹配规则**：多 P 视频只看分 P 标题（总标题通常是合集名），单 P 看视频标题加分 P 标题；曲名（或别名）按标题边界规则出现、且演唱者中任一位出现，并且只对上一首歌时才挂上。没填演唱者的歌不参与自动匹配。指定 `songId`（「为这首歌找资源」）时，单 P 视频和指定了分 P 的链接直接挂到这首歌，多 P 视频仍按规则匹配。
- **自动标注**：人声沿用现有标题规则，写进资源的 `vocal` 字段，判断不了是 `unknown`（2026-12-08 起人声是字段不是标签，网页侧栏按它现算出 On Vocal / Off Vocal / 未标注Vocal 三个筛选项）。原来还按标题自动标 LIVE，2026-12-06 去掉：用处不大，「ラブライブ」也会误中；LIVE 现在写进资源的关键词）。UP 主不写成标签，网页侧栏按 `uploaderMid` 现算，名字取 `uploaders` 表（§3.4）。
- **资源 id** 固定为 `v_<BV号>_<分P>`，同一分 P 不会重复收录。
- **审核**：网页侧栏「属性」页有审核状态筛选项（已审核 / 未审核 / 待入库 / 已排除，按资源的 `status` 现算），筛选「只看已审核」或找待审核资源都用现有筛选。通过、排除在编辑模式里操作（单条或批量），随编辑一起保存；没有另做 `/api/review`。
- **报错**：`POST /api/reports`（未登录也可以）记一条报错并把资源退回未审核；`GET /api/reports` 给编辑者看未处理的报错，编辑模式下显示在对应资源上；资源被通过或排除时报错自动关闭。
- **未挂歌的资源**在编辑模式下可以「建为歌曲」：以分 P 标题或视频标题新建一首歌并挂上，再改歌名和演唱者。
- **仍未做**：API Key 与 `PUT /api/songs/by-ref/:ref`（到第 6 步外部项目真正需要时再做）、网页上的操作历史与撤回界面、旧 BV 链接回灌脚本。订阅来源的卡拉 OK 关键词过滤放到第 4 步。

### 第 3 步之后的调整

- **审核权限**：只有管理员（`admins` 账号，或 `profiles.role = 'admin'` 的普通账号）可以改审核状态（通过、排除、撤销排除），其他人改返回 403 `REVIEW_FORBIDDEN`。（第 6 步起：人手动添加、新建的直接算已审核，见 §4；收录接口不再接受 `review` 字段，添加弹窗去掉「直接标为已审核」。）
- **同名歌曲询问**：收录后没挂上的分 P 会带上曲库里同名的歌（只看曲名，最多 5 首），网页逐条询问要不要挂上。
- **弹窗**：全部成功且没有待确认的同名歌曲时自动关闭并提示结果；有失败或待确认时保留。
- **快速搜索**：「为这首歌找资源」默认只搜「纯k投屏」「ニコカラ」两个后缀的第 1 页、不读视频详情（`/api/bilibili-search?quick=1`），几秒内返回；「搜索更多」才走原来的完整搜索。搜索请求在全局刻意串行、相邻请求间隔 1–2 秒以上，以免触发 B 站风控，所以提速靠减少请求数，不靠并发。搜索结果和收录结果都可以点开原视频。

- **审核页**（仅管理员，页头「审核」，数字为待审核资源数）：待审核 / 被报错 / 已排除三个分类，最新收录的在前。每条资源可以就地关联到同名候选歌曲、搜索选择其他歌曲、新建为歌曲或解除关联，「通过 / 排除 / 撤销排除」立即生效，支持全选批量处理。编辑模式不再负责审核，只改内容。
- **排除的含义**：被排除的资源保留在库里但不显示，再次提交同一分 P 时返回 `rejected`（「此前已被排除，不会重新收录」），用于挡住订阅里反复出现的无关视频和乱提交；误排除可在「已排除」里撤销，回到待审核。想彻底去掉、允许以后重新收录，在编辑模式里删除。
- **报错与审核分开**：报错不改变资源的审核状态。管理员在「被报错」里改正后标为**已解决**，报错不成立则**忽略**（`POST /api/reports/resolve {videoIds, resolution: "resolved" | "ignored"}`，记录处理人与时间）；资源被排除时其上的报错一并算作已解决。一条资源只出现在一个分类里：有未处理报错的只在「被报错」，处理完后若仍是未审核才回到「待审核」。审核页可以直接改人声标签。审核页角标为待审核与被报错资源数（去重）。
- 歌曲本身的审核状态还没有界面（普通账号新建的歌是未审核，前台目前不区分）。

### 第 4 步（已完成）

- **订阅**（仅管理员，页头「订阅」）：支持 UP 主空间 / UID、合集、列表、收藏夹。服务进程内每 5 分钟一轮（启动 1 分钟后第一轮），每轮最多扫描一个到期的订阅（启用、没在扫描、距上次扫描超过间隔，默认每天）。新视频交给收录流水线，写成未审核，来源记为 `subscription:<id>`；已在库里的视频（包括被排除的）跳过。UP 主订阅默认只收标题含卡拉 OK 关键词的视频，合集 / 列表 / 收藏夹默认全收，可逐个切换。
- **视频分 P 订阅**：有些 UP 主不发新视频，而是在同一个视频里持续追加分 P（例如 BV1S54y187aK，已有 101 P）。直接订阅这个视频，每次扫描读取全部分 P，只收新出现的；已收录和被排除过的分 P 跳过；不做关键词过滤，名称默认取视频标题。这类分 P 标题通常只有歌名，不会自动关联歌曲，在审核页按同名候选关联。
- **增量**：UP 主投稿和收藏夹是最新在前，第一次完整扫完之后平时只读到没有新视频的那一页为止；合集和列表是最早在前，每次完整扫描。
- **立即扫描**在后台开始，接口立即返回 202，网页每几秒刷新一次状态；一个订阅同一时间只会有一次扫描，进程中断超过 1 小时的扫描可以重新开始。
- **失效检查**：按「失效检查运行间隔」（默认 24 小时）开始一次检查，把超过「失效复查间隔」（默认 168 小时）没确认过的资源按 BV 号逐个查完；速度由共享的 B 站风控策略控制，每轮（5 分钟）最多查 200 个视频，没查完下一轮接着查；连续 5 个视频查不清就暂停 10 分钟，查不清的视频 6 小时后再试。确定失效（下架、不存在、仅 UP 主可见、分 P 已删）的标为不可用，不删除；恢复的标回可用；查不清的不改。状态变化记入操作日志（操作者 `system:checker`）。暂未顺带刷新排序权重。
- **确认可用性的其他途径**（不额外请求）：刚收录的资源记为刚检查过；订阅列表里出现的视频，库里它可用的分 P 都算刚确认过；视频分 P 订阅每次扫描按完整分 P 列表更新可用状态。列表里没出现、或列表标为失效的视频不做推断，等到期复查。
- **完整扫描**：最新在前的订阅每隔「完整扫描频率」（默认 5）次扫描完整读一遍来源（最多 200 页），其余只读到没有新视频的那页。复查间隔应长于「订阅扫描间隔 × 完整扫描频率」，订阅页不满足时会提示。
- 三个设置与检查状态在订阅页「订阅与失效检查」里查看和修改（`GET/PATCH /api/maintenance`，`POST /api/maintenance/check` 立即检查），存于 `app_settings`。
- 订阅、失效检查和网页搜索共用同一个 B 站限速，后台任务量很小，不会挤占交互请求太多。`READ_ONLY=true` 时不跑后台任务。

### 第 4 步之后：状态页

- **状态页**（页头「状态」，所有人可看，连着服务端时才有）：一页看清网站当前状况，`GET /api/status`（服务端缓存 5 秒；有任务在跑时网页 5 秒刷新一次，否则 30 秒，页面不可见时不刷新）。
  - 运行状况：服务已运行多久、后台任务是否在跑（只读模式不跑）、B 站访问（正常 / 降速中 / 被限流到几点，来自网页搜索、订阅扫描、失效检查共用的限速策略）。
  - 曲库：歌曲、资源、近 7 天新增、待复查、待审核、被报错、不可用、已排除。管理员点待审核 / 被报错 / 已排除直接进审核页对应分类。
  - 后台任务：进行中的订阅扫描（已读几页、新收录几个）与失效检查（已查 / 本次到期的视频数，暂停时显示到几点）；下一个订阅扫描与下次失效检查的时间。
  - 最近动态：订阅扫描、失效检查、手动添加的结果（`task_runs`，保留 90 天）；同一个人 2 分钟内连续的手动添加合并成一条。可展开看这次收录（失效检查为状态变化）的资源，`GET /api/status/runs/:id`。
- **按身份隐藏**：访客看不到手动添加的提交人与失败的具体原因（只显示「失败」），其余与管理员相同。不设角标或红点。
- 服务重启时，没跑完的订阅扫描记为「服务重启，扫描中断」；失效检查跨轮延续，重启后接着记在同一条里。
- **用词**：界面上「拒绝」统一改称「排除」（已排除 / 排除 / 撤销排除），接口与数据里的值仍是 `rejected`。

### 第 5 步（已完成）

- **点歌平台接口**（`modules/ktv/model.ts` 的 `KtvPlatform`）：读房间、按顺序批量追加。karalive 的实现在 `modules/ktv/karalive.ts`（`GET /api/songListInfo`、`POST /api/addSongs`；平台出错时仍返回 HTTP 200，靠 `success`、`msg`、`index` 区分）。以后接 bilikara 再加一个实现。房间身份核对与单首点歌的 B 站资源检查在平台之上的 `client.ts` 里做，与平台无关。
- **单首点歌**（`POST /api/ktv/song`）也走 `addSongs`：歌曲 `id` 由网页生成并在重试时沿用，平台按 `id` 去重，结果不明时直接重试即可。原来的 `request-id` 与「回执不明再回查房单」逻辑删除。仍保留发单前的资源检查，以及资源确定失效时换同曲下一个资源。
- **批量点歌**（`POST /api/ktv/songs`，每次 1–20 首）：浏览器按 20 首一批顺序提交（`domain/ktv/batch.ts`），进度存在 localStorage。某一首不合法时平台整批不加入并指出 `index`，那一首记为失败、其余的重新提交；结果不明时同一批最多试 3 次，仍不行就暂停，页面显示「继续点歌」；房间更换时停下。刷新或关闭网页后，连回同一房间可以接着点，已加入的会被平台跳过。批量点歌不逐首检查 B 站资源（曲库有失效检查，平台也会解析链接）。
- 删除服务端批量队列：`ktv_batches` 表（启动时 `drop table if exists`）、批量执行器、`/api/ktv/batches`。

### 第 6 步之后：待入库与规则预审

- **关键词**（`songs.keywords`、`videos.keywords`，2026-12-08）：歌曲上放作品名、类型（如 gal）这类难以分类、审核压力大的信息，资源上放 LIVE、整活、和声版这类不需要在侧栏筛的说明。只参与搜索，不参与自动挂歌和审核页的同名候选；需要匹配的其他叫法写在歌曲的 `aliases`。编辑模式里歌曲在「改名」表单里改，资源行有「关键词」按钮。
- **B 站视频标签**：收录时一起读视频标签（每个视频多一次请求），原样存进 `videos.source_tags`，曲库接口返回 `sourceTags`，网页搜索时与视频标题一起匹配；不进站内标签表。
- **待入库**（`status = 'pending'`，界面上起初叫「待确认」，只用于资源）：规则见 §4。曲库接口默认不返回（与已排除一样），状态页的资源数、近 7 天新增、不可用都不算它，另列「待确认」。审核页「待确认」分类写明原因（没有关键词 / 时长异常），通过或排除；页头角标把它算进去。歌曲不能设成待确认。
- **规则预审**：「待审核」不分组，按完整程度排序：每条写明缺什么（未关联歌曲、人声未判断、时长异常、链接已失效），缺得多、缺得要紧的在前，越往下越完整，看到下面都没问题时用勾选批量通过。仍要人点，不自动通过。
- 写请求成功后清掉状态页缓存（`http/api.ts`），审核、收录完打开状态页就是新的数字。

### 第二批：浏览与新建歌曲

- **分类取交集**：每个分类各成一组，选了几个就要都满足（找点歌合战这类跨企划的歌）；人声、审核状态、UP 主等仍是组内任选其一，组与组之间都要满足。已选的项即使交集为空也留在侧栏，方便取消（6b 之后的规则见 §3.3「网页侧栏与筛选」）。
- **默认不显示没有资源的歌**（`use-catalog-browse.ts`）：曲库里一首资源都没有的歌默认隐藏，工具栏「显示无资源的歌」切换（记在本机偏好），列表末尾提示「另有 N 首还没有资源的歌没有显示」。编辑模式、收藏页、筛「未收录」时总是显示；侧栏数字按显示出来的歌算，「未收录」把隐藏的加回去。
- **单独新建歌曲**：页头「添加」弹窗分「添加资源 / 新建歌曲」两栏。新建填曲名、演唱者、别名，可勾分类，写成已审核；曲名与演唱者都相同的歌已存在时不让建。

### 审核放开与防捣乱（2026-12-04 商定）

用户本来就能直接加歌、编辑（写成已审核），审核只是确认机器的判断，所以审核也放开给所有登录用户。不做撤回界面（被破坏的记录之后又被正常编辑时，撤回要处理冲突，不值得）；防捣乱靠下面几样，让捣乱的边际效益很低：

- **权限**：`canReview`（所有登录账号）管审核，`canManage`（管理员账号或 `profiles.role = 'admin'`）管订阅、导入、API Key、维护设置、停用账号和状态页里的提交人与错误原文。以后要把审核收回给受信任的人，只改 `canReview`。
- **按账号限流**（`modules/catalog/quota.ts`）：普通账号每小时最多改 1000 条（编辑、审核、收录、处理报错都算），超过的那一批整批不生效，返回 429 `EDIT_QUOTA`。计数在内存里，服务重启清零。原来按 IP 的每分钟请求数限流照旧。
- **检测**：状态页「近 24 小时修改」（只给管理员）按账号列出改了多少条、最近一次时间、是否被限流过。
- **停用账号**：`profiles.disabled`；`PATCH /api/admin/users/:id {disabled}`（管理员，管理员账号不能停用）。停用后不能登录，已有会话立即失效。
- **回退**：操作日志照记；整体靠数据库备份恢复，个别记录按日志手工修。

### 第四批：人声检测与 Key 权限

- **API Key 按能做的事给权限**：`api_keys.scopes`，添加工作程序时勾选。每项权限能做什么集中写在 `apps/server/src/modules/keys/permissions.ts`：`import`（企划导入）= 领 `import` 任务、交目录；`vocal`（人声检测）= 改资源的 `vocal` 字段。Key 只登记、只领得到允许的任务；用 Key 改曲库走和网页一样的接口（如 `PATCH /api/videos/:id`），`applyChanges` 里统一检查：只能是修改、且改的每个字段都在权限里，否则 403 `KEY_FORBIDDEN`；Key 不能回退。不收 Key 的接口一律 403「这个接口不接受 API Key」。导入页「导入程序」改称「工作程序」。
- **人声检测是外挂模块**（工作程序在 `apps/vocal-worker`，Python；本站没有专门的人声接口）。2026-12-08 改：本站不再给它建任务、不存它的检测记录，换一个检测程序不用动本站。
  - 工作程序自己每 15 分钟读一次公开曲库（`GET /api/library`，待入库和已排除的不在里面），挑 `vocal` 为 `unknown`、可用、时长 10 秒到 12 分钟的资源；下载音轨，用 PANNs MobileNetV2（ONNX，20 MB，随仓库提供，不需要 PyTorch，进程约 150 MB）按 10 秒窗口打 Singing 概率，取有声窗口的均值自己判定（阈值在 `apps/vocal-worker/scoring.py`）：≤ 0.03 为 Off，≥ 0.12 为 On，中间留给人。
  - 有把握的调 `PATCH /api/videos/:id {vocal: "on" | "off"}` 设好。`vocal` 权限就是资源 `vocal` 字段的修改权限：本站作为发 Key 的一方只管有没有这个权限，不管对方改哪些、什么时候改，「只挑未标注的」是现在这个程序自己的做法。和网页编辑一样写操作日志（操作者 `key:<id>`），出了问题吊销 Key 即可。（原来人声是三选一的标签、另有 `PUT /api/vocal` 接口，2026-12-08 改成字段后去掉。）
  - 拿不准的和失败的记在工作程序自己的状态里，存在本站给这个 Key 的存储（见下），换机器不丢：拿不准的同一模型不再查，换了模型重查；下载或推理失败的隔 24 小时再试，最多 3 次；`vocal` 已经不是 `unknown` 的记录自动清掉。
  - 模型与阈值（2026-12-05）：在国内机器上用旧曲库标题写明 On / Off 的资源比较。120 首上，原来的 Cnn14 逐帧模型（312 MB，进程约 1 GB）零错判时自动判定 90 首，MobileNetV2 108 首、Cnn10 109 首；两者相当，选更快更小的 MobileNetV2。阈值用另外 400 首加前 120 首定，先排除整活、打 call、混音、和声、导唱版（13 首）：499 首里没有判错，86% 自动判定；重叠区里的 Off 多是保留和声的正常伴奏，留给人。判定用有声窗口的均值：看过逐窗口起伏，分位数、高分窗口均值都不如均值（低分的 On 是整首都低，带和声的 Off 反而有高分窗口）。
  - 术曲：四个模型给合成人声 On 的分数都只有真人歌的一半左右（Off 不受影响），换模型解决不了；MobileNetV2 在 101 首术曲上自动判定 68%、错 1 首。决定不单独处理，留在灰区给人。
- **Key 的存储**（`modules/keys/storage.ts`，表 `key_storage`）：每个 Key 可以在本站存几份 JSON，给外挂程序放自己的状态，`GET / PUT / DELETE /api/workers/storage/:name`，只有 Key 本身能读写（管理员登录也不行）。每个 Key 最多 20 份、每份 1 MB；`PUT {value, expected?}` 带上读到的 `updatedAt` 时不一致返回 409，防两个进程互相覆盖。吊销 Key 时一并删除。
  - B 站音频 CDN 拒绝境外 IP，工作程序要放在国内机器上或走回国代理。

### 2026-12-04 商定的几批（都已完成）

1. 回灌前：B 站视频标签、待入库、规则预审；回灌脚本（仓库外，见 §10）。
2. 浏览：企划 / 系列组内交集、默认隐藏没有资源的歌、「添加」弹窗新建歌曲（见「第二批」）。
3. 操作历史：改为审核放开与防捣乱，不做撤回界面（见上）。
4. 机器判断层：Key 按用途给权限、人声检测工作程序（见「第四批」）。
5. 不做：歌手 / 乐队筛选（演唱者留给搜索）；按曲库去 B 站搜歌。偶像大师来源里没有演唱者的歌照常导入，以后手工补。

### 收尾（2026-12-06–07）

- **标题人声规则**只认 6 个写法（off vocal、vocal off、伴奏 / on vocal、vocal on、原唱），多 P 只看分 P 标题，其余交给人声检测；不再自动标 LIVE（见第 3 步记录）。
- **工作程序的 systemd 服务**：`ops/workers/`（企划导入、人声检测，从单独的仓库检出运行，和网站发布目录分开）。
- **清理**：共享包里只剩在用的规则，旧导入核对、兄弟分 P 推断、时长筛选等没人调用的代码删掉；备份恢复检查改按 `schema.sql` 建表、比较九张表。

### 上线前还剩

切新库部署（旧库留着），注册账号后把 `role` 设为 `admin`；三个企划各跑一次全量；跑回灌；再开订阅。之后用真实环境核对 karalive 房间点歌、订阅与失效检查的节奏、人声工作程序。遗留：分 P 重排、按标签搜索、失效检查顺带刷新排序权重。

## 13. 实施步骤

| 步骤 | 内容                                                                                              | 完成后的状态                                                               |
| ---- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 0    | 本文档                                                                                            | 设计确认                                                                   |
| 1    | 按 §11 删除                                                                                       | 只剩检索、收藏、点歌、账户和整份曲库编辑；生产的企划自动更新停止（已完成） |
| 2    | 新建表、逐条读写接口、操作日志；前端改为直接调接口，去掉同步                                      | 空库，曲库按条维护（已完成）                                               |
| 3    | 提交流水线、审核状态、报错、审核视图、单曲重新检索；可选回灌旧 BV 链接                            | **第一个完整可用版本**（已完成）                                           |
| 4    | 订阅与失效检查                                                                                    | 资源自动增长（已完成）                                                     |
| 5    | 点歌目标平台抽象；批量点歌改为分批调 karalive `addSongs`，删除服务端队列                          | 服务端不再跑点歌队列（已完成）                                             |
| 6    | 企划导入（`apps/importer`，见 [importer.md](importer.md)）；放宽审核规则（§4）；歌曲排除；API Key | 企划目录恢复自动更新（已完成）                                             |
| 7    | 审核放开、按账号限流、停用账号（不做撤回界面）；浏览与新建歌曲；待入库与规则预审                  | 登录用户都能编辑和审核（已完成）                                           |
| 8    | Key 按用途给权限；人声检测工作程序（MobileNetV2 / ONNX）；工作程序 systemd 服务                   | 人声自动标注（已完成）                                                     |

## 14. 待确认

暂无。
