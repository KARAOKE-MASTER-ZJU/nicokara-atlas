# ECS 后端与运维

## 目录导航

| 目录 | 查找内容 |
| --- | --- |
| [http](<http/>)、[db](<db/>) | API 路由、请求体处理；数据库连接与结构初始化 |
| [accounts](<accounts/>)、[library](<library/>) | 登录、用户、收藏、审计；曲库、历史和标签 |
| [resources](<resources/>)、[metadata](<metadata/>) | 搜索/来源导入、资源检查与队列；来源曲库、元数据和歌曲核对 |
| [originals](<originals/>)、[ktv](<ktv/>) | 网易云/QQ 原唱候选；房间点歌、资源和批次 |
| [schedules](<schedules/>)、[tasks](<tasks/>)、[vocal](<vocal/>) | 定时与订阅调度；任务历史；人声任务、音频与文件管理 |
| [tests](<tests/>) | 跨模块 PostgreSQL 集成检查；领域回归测试仍与各模块相邻 |

顶层 31 个文件原位保留，包括 [index.mjs](<index.mjs>)、[schedule-worker.mjs](<schedule-worker.mjs>)、[vocal-worker.mjs](<vocal-worker.mjs>)、备份恢复/人工维护脚本、SQL、服务与 Nginx 配置及说明，避免改变既有启动、运维与部署路径。目录重组保留原有命令入口、接口或数据库行为。完整速查见[架构导航](<../docs/architecture.md>)，检查边界见[测试说明](<../tests/README.md>)；以下历史运维记录原样保留，带日期的状态以相应后续记录为准。

> 当前开发入口与配置隔离规则以[根目录 README](../README.md)为准。新克隆默认本地模式；生产仍使用本机 `/etc/nicokara-atlas/app.env`。下文带日期的迁移记录保留历史事实，不作为新电脑启动步骤。生产当前入口为 https://nicokara-atlas.com 。

## LL-Fans 在线曲库更新

已部署 `nicokara-llfans.service` / `nicokara-llfans.timer`，每周二北京时间 00:00 自动重新采集系列 1—8；下一次为 2026-10-13 00:00。手动执行 `systemctl start nicokara-llfans.service`。任务运行 `/opt/nicokara-atlas/current/scripts/metadata/llfans-server-update.mjs`，成功缓存、原始响应、选版结果和运行报告保存在 `/var/lib/nicokara-atlas/metadata/llfans/`。使用单并发和至少 1 秒请求间隔，遇到拒绝访问/验证码停止，分页不完整不更新在线曲库。

按用户指定规则取最小版本 ID 对应的具名非伴奏演唱者作为原唱，不核验 cover。歌曲按来源歌曲 ID 数值排序，完整原文歌名作为歌名，系列名称建立 track 层级「シリーズ」标签，无颜色；筛选顺序为企划、シリーズ、歌手。LL 歌手字段按日文顿号「、」拆成独立歌手标签，「×」不拆分，显示名称保留来源原文。原始版本、角色及 CV 证据同时存入附加元数据表。

线上写入使用数据库行锁，曲库与元数据在同一事务提交，旧曲库保存到 `library_history`。重复运行不重复创建歌曲或版本，资源使用稳定的 `llfans:selected:歌曲ID` 关联；人工歌名、歌手显示名和备注保留。来源移除的歌曲只报告，不自动删除。PostgreSQL advisory lock 防止重叠运行。

2026-10-07 首次服务器采集新增 917 首 / 917 个所选原唱，来源版本总数 3,329，耗时 23.29 秒；公网核对保留既有 1,448 个视频。LL 相关测试与类型/构建通过。全量旧测试另有 6 项失败：4 项浏览器测试缺少 window.addEventListener 模拟，2 项既有人声规则与测试预期不一致，未修改这些无关逻辑。

2026 年 10 月 7 日正式迁移完成。公网 HTTPS 已验证，Supabase 旧站写入已冻结，最终数据已导入，`current` 与 Nginx 已切换。正式入口为 https://nicokara-atlas.com，HTTP 和 `www` 自动跳转到根域名 HTTPS；原 IP 入口仍可访问，原 Cloudflare 网址仅提供临时跳转。

应用由 Nginx、Node.js 24 和 PostgreSQL 17 提供服务。浏览器只访问 ECS 的 `/api`，Supabase 仅由备份任务访问，不参与网站日常读写。ECS 实例为杭州 `i-bp1cs5p1pc3b0in8xx0j`，公网 IP 为 `47.114.43.254`。

## 路径与服务

域名接入（2026-10-07，已完成）：用户在阿里云 DNS 添加 `@` 与 `www` 的 A 记录，均指向 `47.114.43.254`。已有 Workbench RAM 密钥调用 DNS API 返回 `Forbidden.RAM`，后续 DNS 修改需使用控制台或取得对应域名权限。`scripts/domain-dns.ps1` 可用于检查和配置。

已启用 `/etc/nginx/conf.d/nicokara-domain.conf`（来源 `server/domain-https.conf`）。域名证书为 `/etc/letsencrypt/live/nicokara-domain/`，首次有效期截至 2027-01-05；续期沿用现有 timer 与 deploy hook。通过本机公网请求验证首页 200、API 健康、HTTP/www 的 308 跳转及证书校验成功。原 IP 配置保持可用。临时 HTTP 配置备份位于 `/var/tmp/nicokara-domain-http-20261007.backup`。备案状态和备案号仍需从控制台核实，之后补入网站页脚。

| 项目 | 位置 |
| --- | --- |
| 当前发布版本 | `/opt/nicokara-atlas/current`，指向 `releases/` 中的目录 |
| 应用配置 | `/etc/nicokara-atlas/app.env`，数据库连接、公开编辑开关、本地开发允许来源 |
| 备份凭据 | `/etc/nicokara-atlas/supabase.env`，仅 root 可读 |
| 备份解密密钥 | `/etc/nicokara-atlas/backup.key`，仅 root 可读 |
| 本机加密备份 | `/var/lib/nicokara-atlas/backups/` |
| 迁移源快照 | `/var/lib/nicokara-migration/`，仅 root 可访问 |
| Nginx 配置 | `/etc/nginx/conf.d/nicokara-atlas.conf` |
| HTTPS 证书 | `/etc/letsencrypt/live/nicokara-ip/` |
| 数据库 | PostgreSQL `nicokara_atlas`，仅本机连接 |

服务：`nicokara-ecs`、`postgresql-17`、`nginx`。定时器：`nicokara-backup.timer`、`nicokara-certbot.timer`。查看日志使用 `journalctl -u nicokara-ecs` 或 `journalctl -u nicokara-backup.service`；不要把配置文件内容打印到日志。

## 数据与权限

曲库保持原来的 JSON 结构，服务器生成不重复的版本令牌；保存时通过行锁和精确版本条件检查并发冲突。旧曲库保留最近 100 个服务器版本。本机草稿、IndexedDB 历史及 JSON 导出继续由浏览器负责。

2026 年 10 月 7 日按用户要求删除了原 3 个普通账户、关联收藏及原管理员；旧加密备份仍可恢复历史状态。普通用户需显式注册，再通过用户名和密码登录。自 2026-10-12 起，新注册账号由用户输入并确认密码；不再分配公共初始密码。已经注册的账号、密码、会话和收藏保持不变，账号菜单仍可修改密码。

新密码使用带独立随机盐的 scrypt（N=32768，r=8，p=3），最多同时处理两项普通用户密码计算。新密码无最小长度限制，但不能为空；超过 128 个字符显示“请输入128位以内的密码”。登录和注册按 IP 限速。普通用户会话通过 Secure、HttpOnly、SameSite=Strict 的 __Host-atlas_session Cookie 保持 30 天，数据库只保存令牌哈希；浏览器刷新后可恢复登录。收藏接口按会话中的用户 ID 查询，忽略客户端用户名；改密会撤销该用户所有旧会话并颁发当前新会话，退出会撤销当前会话。

当前 `ALLOW_PUBLIC_EDIT=true` 保留公开编辑模式。设置为 `false` 后保存曲库需要管理员会话；目前没有管理员账户，切换前需要先配置新的管理员。

生产允许列表保留 `http://127.0.0.1:8787` / `http://localhost:8787` 兼容入口，但新克隆不会自动连接。需要线上调试时必须显式配置远程 API 并开启 `NICOKARA_ALLOW_REMOTE_API=true`。日常开发只使用本机后端。其他跨站写入会被拒绝。

## 发布

执行 `pnpm run deploy:check` 检查 ECS 发布包，`pnpm run deploy` 发布至 ECS。发布脚本保留历史目录、原子切换 `current`，应用健康检查失败时恢复旧代码。它不覆盖数据库。服务启动时会执行已审阅的 CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS 兼容结构升级；涉及结构升级的发布前先备份。

Cloudflare 的旧入口只用于迁移期间的回退或跳转；不要再向旧 Supabase 曲库写入。切换时使用 `supabase/freeze-after-ecs-migration.sql` 冻结旧端写入。回退前必须先导出 ECS 后续修改；仅恢复旧代码或执行解冻 SQL 不会自动合并两边数据。

## 备份与恢复

每日北京时间 02:30（随机延迟最多两分钟）创建 PostgreSQL 自定义格式备份，AES-256-GCM 加密后上传 Supabase 私有 bucket `nicokara-ecs-backups` 的 `database/` 路径。本机和云端各保留最近 30 份。每次备份都会下载云端副本核对 SHA-256 和解密结果；首次迁移还必须在独立数据库完成恢复验证。

备份成功记录在 `backups/status.json`。检查其中的 `checkedAt`，不能仅根据历史 `success:true` 判断最近一次任务成功。失败会使 systemd 任务失败，并记录日志。每日备份意味着故障时可能损失最近一天的数据。

手动备份：`systemctl start nicokara-backup.service`。恢复前先停止写入，并保留当前数据库备份；先恢复到新数据库验证，再切换应用连接。`server/restore-check.mjs` 会从 Supabase 下载并解密备份，通过 `RESTORE_DATABASE=atlas_restore_...` 恢复到预先建立的独立数据库，比较六张业务表。它不会修改在线数据库。

恢复入口兼容单文件与分片清单；分片顺序、大小、哈希及解密认证全部通过后才调用 `pg_restore`，成功或失败均清理私有临时目录。恢复目标须为空且不同于来源库。比较的是备份时的数据与当前来源库，执行一致性演练时须暂停写入。格式、离线回归与使用合成数据的真实 PostgreSQL 演练见[备份说明](../docs/ecs-backups.md)。

备份密钥与加密文件必须分别保留。若本机有 `outputs/ecs-recovery/backup-key.dpapi`，可在同一 Windows 用户和电脑下使用 `ConvertTo-SecureString` 解密，随后用 `NetworkCredential` 取出密钥用于恢复；该文件不能直接在另一台电脑解密。换电脑前应另行建立安全的密钥恢复副本。

IP 证书有效期较短，`nicokara-certbot.timer` 每日检查两次续期；续期完成自动检查并重载 Nginx。HTTP 的 ACME 验证目录始终保留原路径 `/opt/nicokara-atlas/dist/.well-known/acme-challenge/`，其余 HTTP 请求跳转 HTTPS。

## 验证

`pnpm test` 会先编译服务端。直接运行 Node 入口或 PostgreSQL 检查前，请先在仓库根执行 `pnpm run build:server`。ECS 发布包已编译，仍由 Node 运行原有 `server/index.mjs`、调度和 Vocal 入口。`server/tests/integration.check.mjs` 需要真实 PostgreSQL，使用 `ATLAS_TEST_SCHEMA=atlas_test_...` 在独立 schema 测试并发保存、错误关联、跨站写入、用户名收藏、管理员登录与会话、备份加密完整性，最后清理测试 schema。
# 搜索请求动态限速

搜索采用普通接口 `/x/web-interface/search/type`（无需 WBI 密钥或签名）、全局单并发及收藏排序，每个查询词最多 5 页。最近 20 次搜索请求的拒绝率决定间隔：0% 为 1–2 秒、至多 5% 为 2–3 秒、至多 15% 为 3–5 秒、至多 25% 为 5–8 秒、更高为 8–12 秒。不足 20 次按已有样本计算。

非空验证凭据、HTTP 412/429、接口 -352/-412 计为拒绝；网络故障和 5xx 单独处理。连续 3 次拒绝触发全局 3 分钟冷却，之后从最慢档继续；连续成功 10 次且拒绝率允许时才加速一档。当前歌曲失败后在本首重试，最多尝试 3 次，两次重试前分别等待 5 秒、10 秒，并遵守现有全局限速和风控冷却。参数错误等不可重试请求直接失败；三次失败后保留当前歌曲进度并暂停 10 分钟，到期或手动继续后重试本首，成功后才进入下一首；打上 track 层级“待重新搜索”标签并记录本轮尝试次数。搜索成功时移除标签；暂停或取消中止重试等待。

`search_runtime_state` 保留限速与冷却状态，`search_request_cache` 保留分页进度及 30 分钟成功缓存；验证失败不缓存为空结果。后台不强制刷新，手动 `refresh=1` 可绕过完整结果缓存。数据库结构为新增表，不重置现有任务或资源。


## .top 域名配置（2026-10-08，等待备案）

`nicokara-atlas.top` 与 `www.nicokara-atlas.top` 的公开 A 记录均已确认指向 `47.114.43.254`。已添加 `/etc/nginx/conf.d/nicokara-top.conf`，当前为 `server/domain-top-http.conf` 的 ACME 验证配置，其他请求返回 503，Nginx 语法检查和重载成功。

公网实际返回阿里云 Beaver 的 403，页面标题为 `Non-compliance ICP Filing`。Let's Encrypt 对两个域名的 HTTP-01 验证均因 403 失败，尚未签发 `.top` 证书，也尚未启用其 HTTPS 配置。原有 `.com` 和 IP 配置未改动。

完成该域名的 ICP 备案或阿里云接入备案、解除公网拦截后，执行 `scripts/ecs-command.ps1 -CommandFile outputs/configure-domain-top.sh -Timeout 180`，签发 `nicokara-top` 证书并加载 `server/domain-top-https.conf`。启用后需验证根域名首页、API、HTTP/www 跳转和证书；续期使用现有 certbot timer 与 Nginx deploy hook。

## 搜索效率优化（2026-10-09）

B 站上游请求设置 15 秒超时，取消信号继续传递。搜索保持全局单并发、原有动态限速和每个查询词最多 5 页；不跳过验证要求。完整视频分P与时长元数据按 BV 号缓存 30 分钟，不缓存失败或不完整响应。资源去重以规范资源标识集合实现，保留分P及不同歌曲关联规则。日志增加 Search page、Search cache、Search summary 与 Resource song 的耗时、结果数及失败信息，不输出 Cookie 或验证凭据值。

### 连续失败自动暂停

同一任务连续 5 首歌曲因搜索失败被跳过后，保存进度并自动暂停 10 分钟。暂停期间阻塞后续排队任务，恢复时间保存在既有 retry_not_before 字段，服务重启不丢失。到期从下一首继续，每再连续跳过 5 首再次暂停；任何成功搜索（包括无结果）重置连续失败计数。手动继续可提前恢复，手动暂停不会自动恢复，中断仍可终止任务。

### 统一资源队列与手动核对（2026-10-10）

resource_search_jobs 新增 job_type、source、cursor、total、pending、filtered 列，默认 search 保留旧任务语义。单视频与 UP 主/合集/收藏夹来源任务使用 import 类型，全部通过原有单个 runner 和 advisory lock 742902 顺序执行；查找资源等待任务不跨越来源任务合并，防止排队顺序改变。资源写入、核对记录及游标推进在同一事务内，失败重试保留当前页或视频。服务器重启会恢复 running 任务，手动暂停及风控冷却继续阻塞后续排队任务。

UP 主空间 WBI 列表遇到 HTTP 412/429、业务风控码或验证凭据时，按原有全局限速回退到公开播放列表 `/x/v2/medialist/resource/list`。分页使用最后一个视频的 archive ID，保存到任务 `cursor.nextSourceCursor/sourceCursor`；重启或重试沿用游标，旧任务缺少游标时顺序重读前面的列表页。备用结果核对视频 ID、游标推进和所属 UID；作者 UID 不同时，通过视频详情的 `staff` 确认目标 UP 为联合投稿成员。`total_count` 仅为上游计数，可能包含不可访问投稿，短页也可能继续有公开内容，因此沿游标读取至 `has_more:false`（此时允许 `media_list:null`）。总数在读取期间保持未知，末页根据已处理条数与本页条数计算实际可导入总数，不按总数或固定每页 30 条推断结束。备用接口失败仍保留原暂停冷却机制，不把读取失败当作空列表。成功回退后，同一 UP 主在进程内 30 分钟沿用备用接口，避免每页重复请求已拒绝的空间接口。

单视频导入与资源检查共用 `packages/bilibili/src/video-details.mjs`：普通详情 `/x/web-interface/view` 遇到风控拒绝时，建立匿名访客 Cookie、读取 WBI 签名信息，再请求 `/x/web-interface/wbi/view`。批量导入和资源检查中的访客初始化、签名及详情请求均逐次遵守共享限速与冷却，资源检查不嵌套占用限速器，真实删除/仅自己可见等业务码继续按不可用处理；导入标签请求同样限速；访客会话在进程内缓存 30 分钟，备用读取失败时清除。备用详情仍须通过视频标识与完整分 P 校验，标签读取失败不写入半成品。失败响应及任务记录保留具体阶段、HTTP 状态、B 站业务码和重试属性，区分风控拒绝、上游错误和元数据不完整。资源检查卡片分别显示检查未成功、部分完成、正常完成或已停止，失败资源明确提示未更新，不把处理结束显示为资源更新成功。

任务页单选一首歌曲后可“手动添加资源”，使用同一来源导入队列。请求 `manualImport` 包含 `trackId`、可选 `versionId` 和 1–50 个视频 URL；多原唱必须明确选择。带 `?p=` 的链接只添加对应分 P，否则添加全部分 P。手动路径直接写入指定歌曲及原唱，不运行歌曲归属、字幕/时长筛选，不受旧核对/忽略记录阻止，也不读取来源标签以筛选内容；仅按视频与分 P 标题识别 On/Off Vocal，无法判断时仍保留并标记未标注 Vocal。同一歌曲已有的 BV/分 P 不重复添加，目标歌曲或原唱失效时暂停且不推进游标。

resource_import_reviews 独立持久化无法唯一归类的合格资源，按 BV/分P 保持唯一。手动核对匹配已有歌曲与版本、保留到未归类或忽略；已处理状态保留，重复提交不会重复入库；已核对资源从曲库删除后，再次导入会按当前规则重新匹配，仍需核对时原记录原子重开为 pending，并关联本次任务。已忽略及尚待核对的记录继续保留，不自动重开；曲库仍存在对应 BV/分P 时继续判重。列表分页且不依赖浏览器缓存。普通资源 pending-review 审核标签与歌曲归类核对是不同步骤。新结构全部为兼容新增，不重置已有曲库、任务和用户。

合集/列表/收藏夹来源接口明确返回业务码 `-404` 时，返回 `410 / SOURCE_NOT_FOUND / retryable:false`。导入任务只尝试一次即进入 `failed`，不推进游标、不清理已导入资源、不安排 10 分钟重试。对应订阅显示来源失效，保存 `config.sourceUnavailable` 并停止自动更新；统一启用或立即更新会跳过失效项，用户可在编辑中移除旧订阅后添加新链接。单个成员视频或辅助 UP 主信息查询失败不触发整个来源失效；网络错误、限流和验证仍保留原重试策略。失败导入任务可通过关闭按钮清理，订阅保留失效说明。

## 曲库历史保留（2026-10-12）

已完成或已中断任务的关闭按钮调用服务器 dismiss 操作，永久删除对应队列记录；排队、运行和暂停状态受 SQL 条件保护。旧版本保存在浏览器 atlas-dismissed-tasks-* 及 atlas-dismissed-resource-job-v2 的关闭 ID，会在登录后的任务轮询前自动同步删除，失败保留记录并重试。删除任务不删除曲库结果、审计活动或资源核对记录。

资源检查（包括每日定时检查）同时读取视频主标题、分 P 标题及 CID。已保存的 CID 仍存在时，跟随该分 P 的新页码更新资源 URL，避免 UP 主调换 On/Off 顺序后错链；无旧 CID 或原 CID 已替换时检查当前页。主标题、分 P 标题、页码或 CID 变化时更新来源标题和显示标题，使用共享标题规则重新识别 On/Off Vocal，无法判断则标记未标注 Vocal；其余标签保留，来源信息未变时不覆盖人工标签。缺少标题信息或请求失败不会擦除已有标题和 Vocal 标签。

普通视频详情接口出现风控拒绝后，共享读取器在同一进程内记住该接口 30 分钟，后续视频直接使用签名详情，不再逐个重复请求已被拒绝的接口。到期只允许一个恢复探测，成功后恢复普通读取，仍被拒绝则重新等待 30 分钟；访客会话失效或备用读取失败不会清除普通接口的等待时间。每次实际请求仍遵守共享限速，连续 10 次成功后逐档恢复速度，不再受较早失败样本阻碍；连续三次风控拒绝仍冷却三分钟，冷却期间不会因在途成功而降档。任务游标与检查列表的存储方式不变，重启后从已提交进度继续。

所有历史快照写入统一由 history.mjs 管理。手动编辑及手动资源核对保留修改前版本；后台资源检查、搜索、导入、Vocal 标注及元数据同步共用数据库时间判断，最近 10 分钟已有快照时不再写入全量快照，限频跨进程及重启生效。曲库更新、任务进度与审计仍在原事务中实时保存。

API 服务启动及每分钟独立清理历史，按 saved_at 和 version 排序保留最新最多 100 份，同时将快照字段存储总量限制为 256MiB；至少保留最新一份。索引及数据库空闲页不包含在字段预算内。清理删除所有超额版本，使用独立事务和 advisory lock，不占用曲库写锁。过期同步基准沿用既有重新读取及冲突处理。

2026-10-12 恢复时，备份业务数据库（不包含过期历史）与拟保留的 92 份历史后，在停止应用写入期间使用事务内临时表、TRUNCATE 和回填回收历史文件空间；当前曲库版本及内容校验保持一致。恢复备份位于 /var/lib/pgsql/17/backups/history-recovery-20261012，业务备份为 business.dump，保留快照为 retained-history.copy.gz。

## 临时域名（2026-10-11）

当前入口为 https://nshiro.umi-cv.com ，备案中的 nicokara-atlas.com 暂不作为访问入口。该域名已有 Cloudflare HTTPS 代理，首页和 API 指向现有 ECS；同源登录参数校验通过。旧 Worker 入口临时跳转到此域名，保留路径和查询参数。


## 审阅修复（2026-10-12）

曲库写入支持 gzip 请求体：传输上限仍为 8MiB，解压后上限为 64MiB。浏览器对 1MiB 以上请求压缩；超限明确显示 413 并保留本机草稿。压缩、损坏压缩包及解压体积分别校验，不修改 Nginx 原有传输上限。

批量收藏通过 POST /api/favorites/batch，每批最多 500 项，由服务器会话确定所属账号，单条 SQL 保证每批原子性与幂等。客户端保留已成功批次，重试只发送剩余项。

本地启动服务对 /api 请求使用固定 ECS 上游代理，将线上会话 Cookie 映射为仅限本地开发的 HttpOnly、SameSite=Strict Cookie；仅接受 localhost/127.0.0.1 的同源请求。线上 Cookie 安全属性保持不变。允许列表中的跨源响应包含凭据许可。

server/http/review-fixes.pg-check.mjs 使用独立连接的 PostgreSQL 临时表，验证旧账号密码、会话、收藏不变及批量收藏隔离；不会写入真实账户表。普通部署不要添加 -ResetLegacyUsers。

## 正式域名恢复（2026-10-17）

ICP备案和公安备案已通过，主入口恢复为 https://nicokara-atlas.com ，页脚展示两项备案信息。HTTP 和 www 使用 308 跳转到主入口。临时域名 nshiro.umi-cv.com 及原 IP 入口由 server/legacy-entry-redirect.conf 重定向，旧 Cloudflare Worker 使用 wrangler.redirect.jsonc 发布 worker/legacy-redirect.js；均保留路径及查询参数。

先使用 scripts/deploy-ecs.ps1 发布，再通过 scripts/ecs-command.ps1 执行 scripts/activate-primary-domain.sh 激活旧源站跳转。激活前备份 Nginx 配置，检查失败自动恢复配置；保留 IP 证书的 ACME 验证路径。证书续期由 nicokara-certbot.timer 和原有 Nginx deploy hook 负责。

公网核验：正式域名首页、API、备案号和图标、canonical、同源登录参数校验通过；HTTP/www、临时域名 HTTPS 和 IP HTTPS 均 308 跳转到正式域名并保留路径和查询参数。域名证书覆盖根域名及 www，有效期至 2027-01-05。旧 Worker 已发布版本 0dc23299-af85-4e7e-93aa-aafea741537e；当前测试网络访问 workers.dev 连接失败，尚未完成公网跳转验证。

已知外部限制：临时域名的纯 HTTP 入口返回 Cloudflare 522，HTTPS 入口正常。该域名所属 umi-cv.com 区域不在现有 Cloudflare OAuth 账户可见区域内，需由该域名管理方启用 HTTP 到 HTTPS/正式域名的边缘跳转，或提供对应区域权限后处理。

## 关闭两个旧入口（2026-10-17）

按用户要求停用 nicokara-atlas.nsh1ro.workers.dev 和直接 IP 访问。两个 Wrangler 配置均设置 workers_dev=false、preview_urls=false，保留 Worker 代码供回滚。Nginx 对直接 IP 的 HTTP/HTTPS 应用请求返回 410，且不含 Location；仅 nshiro.umi-cv.com 的 Host 保留到正式域名的 308 跳转。保留 ACME 路径以维护临时域名代理使用的源站证书。此节取代前述 IP/Worker 跳转状态。
