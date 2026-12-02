# ECS 后端与运维

本机开发入口见[开发说明](../../DEVELOP.md#本机后端与配置)。修改 API 看 [Fastify 路由](src/http/routes/)，维护曲库写入看[曲库模块](src/modules/library/)，修改数据库连接、限速或任务回执看[基础设施](src/infra/)。修改调度和人声检测分别看[调度模块](src/modules/schedules/)与 [Vocal 模块](src/modules/vocal/)。直接用 Node 运行仓库中的服务端命令前执行 `pnpm run build:server`。仓库编译输出为 `apps/server/dist/`。ECS 保留下面的包内入口路径，发布包已编译，可直接启动。

| 运行项                            | ECS 包内入口                                            | 源码                                     |
| --------------------------------- | ------------------------------------------------------- | ---------------------------------------- |
| 主 API，Nginx 转发至回环端口 8788 | `server/index.mjs`，服务 `nicokara-ecs`                 | [main.ts](src/main.ts)                   |
| 定时任务与元数据子进程            | `server/schedule-worker.mjs`，服务 `nicokara-scheduler` | [schedule.ts](src/workers/schedule.ts)   |
| Vocal 处理                        | `server/vocal-worker.mjs`，服务 `nicokara-vocal`        | [vocal.ts](src/workers/vocal.ts)         |
| PostgreSQL 加密备份与恢复验证     | `server/backup.mjs`、`server/restore-check.mjs`         | [备份与恢复命令](src/operations/backup/) |

定时任务以调度服务和数据库里的任务配置为准。不要同时启用旧的同来源 timer。查看任务与运行记录的入口见[自动更新说明](../../scripts/metadata/automatic-updates.md)，Vocal 的本地环境和模型见[人声检测说明](../../scripts/vocal-detect/README.md)。

## 发布与回滚

Windows PowerShell 的 `pnpm run deploy:check` 只在本机构建和打包。其他平台可按[开发说明的本地打包命令](../../DEVELOP.md#本地验证-ecs-打包)生成同形态产物。独立验包在仓库和 pnpm store 外解包，使用测试数据库。Node 24.19.0 可用 `node --no-experimental-strip-types server/index.mjs` 核对编译产物，无须带 TS 编译器。

获准发布后使用现有 `pnpm run deploy`。它把包解到 `/opt/nicokara-atlas/releases/`，原子切换 `/opt/nicokara-atlas/current`，检查 `/api/health`。失败时恢复旧链接与服务。常规发布不重置账户，也不覆盖环境文件或数据库。回滚代码只切版本，不恢复数据库快照。演练请使用独立 PostgreSQL、合成账号和两份已解包的版本，分别检查切换、回滚后的读写和 schema。

| 运维文件                   | 位置                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 应用环境                   | `/etc/nicokara-atlas/app.env`                                                                                                  |
| 备份凭据与密钥             | `/etc/nicokara-atlas/supabase.env`、`/etc/nicokara-atlas/backup.key`                                                           |
| 本机加密备份、最近成功状态 | `/var/lib/nicokara-atlas/backups/`、其中的 `status.json`                                                                       |
| 站点 Nginx 配置            | [domain-https.conf](../../ops/ecs/nginx/domain-https.conf)、[domain-top-https.conf](../../ops/ecs/nginx/domain-top-https.conf) |

线上出现问题时，先用 `journalctl -u nicokara-ecs`、`journalctl -u nicokara-scheduler` 或 `journalctl -u nicokara-vocal` 查对应进程。检查发布后根页和实际哈希资产可达，不把环境文件打印到日志。两份 Cloudflare 入口的本地检查见 [Worker](../worker/README.md)。旧站跳转仍在，历史 Supabase 曲库不作为回滚数据库。

## 备份、恢复与检查

查看 `journalctl -u nicokara-backup.service` 和 `status.json` 的 `checkedAt`、`verified`。恢复验证需要预先创建与源库不同的空库，且比较期间没有其他写入。步骤和测试命令见[备份说明](../../docs/ecs-backups.md)。其他 PostgreSQL 检查见[测试入口](../../tests/README.md)。

## 历史记录

以下记录只用于追溯当时的部署、数据和验收。当前操作以本页前半部分为准。

### .top 域名配置（2026-10-08，等待备案）

`nicokara-atlas.top` 与 `www.nicokara-atlas.top` 的公开 A 记录均已确认指向 `47.114.43.254`。已添加 `/etc/nginx/conf.d/nicokara-top.conf`，当前为 `server/domain-top-http.conf` 的 ACME 验证配置，其他请求返回 503，Nginx 语法检查和重载成功。

公网实际返回阿里云 Beaver 的 403，页面标题为 `Non-compliance ICP Filing`。Let's Encrypt 对两个域名的 HTTP-01 验证均因 403 失败，尚未签发 `.top` 证书，也尚未启用其 HTTPS 配置。原有 `.com` 和 IP 配置未改动。

完成该域名的 ICP 备案或阿里云接入备案、解除公网拦截后，执行 `scripts/ecs-command.ps1 -CommandFile outputs/configure-domain-top.sh -Timeout 180`，签发 `nicokara-top` 证书并加载 `server/domain-top-https.conf`。启用后需验证根域名首页、API、HTTP/www 跳转和证书；续期使用现有 certbot timer 与 Nginx deploy hook。

### 搜索效率优化（2026-10-09）

B 站上游请求设置 15 秒超时，取消信号继续传递。搜索保持全局单并发、原有动态限速和每个查询词最多 5 页；不跳过验证要求。完整视频分P与时长元数据按 BV 号缓存 30 分钟，不缓存失败或不完整响应。资源去重以规范资源标识集合实现，保留分P及不同歌曲关联规则。日志增加 Search page、Search cache、Search summary 与 Resource song 的耗时、结果数及失败信息，不输出 Cookie 或验证凭据值。

#### 连续失败自动暂停

同一任务连续 5 首歌曲因搜索失败被跳过后，保存进度并自动暂停 10 分钟。暂停期间阻塞后续排队任务，恢复时间保存在既有 retry_not_before 字段，服务重启不丢失。到期从下一首继续，每再连续跳过 5 首再次暂停；任何成功搜索（包括无结果）重置连续失败计数。手动继续可提前恢复，手动暂停不会自动恢复，中断仍可终止任务。

#### 统一资源队列与手动核对（2026-10-10）

resource_search_jobs 新增 job_type、source、cursor、total、pending、filtered 列，默认 search 保留旧任务语义。单视频与 UP 主/合集/收藏夹来源任务使用 import 类型，全部通过原有单个 runner 和 advisory lock 742902 顺序执行；查找资源等待任务不跨越来源任务合并，防止排队顺序改变。资源写入、核对记录及游标推进在同一事务内，失败重试保留当前页或视频。服务器重启会恢复 running 任务，手动暂停及风控冷却继续阻塞后续排队任务。

UP 主空间 WBI 列表遇到 HTTP 412/429、业务风控码或验证凭据时，按原有全局限速回退到公开播放列表 `/x/v2/medialist/resource/list`。分页使用最后一个视频的 archive ID，保存到任务 `cursor.nextSourceCursor/sourceCursor`；重启或重试沿用游标，旧任务缺少游标时顺序重读前面的列表页。备用结果核对视频 ID、游标推进和所属 UID；作者 UID 不同时，通过视频详情的 `staff` 确认目标 UP 为联合投稿成员。`total_count` 仅为上游计数，可能包含不可访问投稿，短页也可能继续有公开内容，因此沿游标读取至 `has_more:false`（此时允许 `media_list:null`）。总数在读取期间保持未知，末页根据已处理条数与本页条数计算实际可导入总数，不按总数或固定每页 30 条推断结束。备用接口失败仍保留原暂停冷却机制，不把读取失败当作空列表。成功回退后，同一 UP 主在进程内 30 分钟沿用备用接口，避免每页重复请求已拒绝的空间接口。

单视频导入与资源检查共用 `packages/bilibili/src/video-details.ts`：普通详情 `/x/web-interface/view` 遇到风控拒绝时，建立匿名访客 Cookie、读取 WBI 签名信息，再请求 `/x/web-interface/wbi/view`。批量导入和资源检查中的访客初始化、签名及详情请求均逐次遵守共享限速与冷却，资源检查不嵌套占用限速器，真实删除/仅自己可见等业务码继续按不可用处理；导入标签请求同样限速；访客会话在进程内缓存 30 分钟，备用读取失败时清除。备用详情仍须通过视频标识与完整分 P 校验，标签读取失败不写入半成品。失败响应及任务记录保留具体阶段、HTTP 状态、B 站业务码和重试属性，区分风控拒绝、上游错误和元数据不完整。资源检查卡片分别显示检查未成功、部分完成、正常完成或已停止，失败资源明确提示未更新，不把处理结束显示为资源更新成功。

任务页单选一首歌曲后可“手动添加资源”，使用同一来源导入队列。请求 `manualImport` 包含 `trackId`、可选 `versionId` 和 1–50 个视频 URL；多原唱必须明确选择。带 `?p=` 的链接只添加对应分 P，否则添加全部分 P。手动路径直接写入指定歌曲及原唱，不运行歌曲归属、字幕/时长筛选，不受旧核对/忽略记录阻止，也不读取来源标签以筛选内容；仅按视频与分 P 标题识别 On/Off Vocal，无法判断时仍保留并标记未标注 Vocal。同一歌曲已有的 BV/分 P 不重复添加，目标歌曲或原唱失效时暂停且不推进游标。

resource_import_reviews 独立持久化无法唯一归类的合格资源，按 BV/分P 保持唯一。手动核对匹配已有歌曲与版本、保留到未归类或忽略；已处理状态保留，重复提交不会重复入库；已核对资源从曲库删除后，再次导入会按当前规则重新匹配，仍需核对时原记录原子重开为 pending，并关联本次任务。已忽略及尚待核对的记录继续保留，不自动重开；曲库仍存在对应 BV/分P 时继续判重。列表分页且不依赖浏览器缓存。普通资源 pending-review 审核标签与歌曲归类核对是不同步骤。新结构全部为兼容新增，不重置已有曲库、任务和用户。

合集/列表/收藏夹来源接口明确返回业务码 `-404` 时，返回 `410 / SOURCE_NOT_FOUND / retryable:false`。导入任务只尝试一次即进入 `failed`，不推进游标、不清理已导入资源、不安排 10 分钟重试。对应订阅显示来源失效，保存 `config.sourceUnavailable` 并停止自动更新；统一启用或立即更新会跳过失效项，用户可在编辑中移除旧订阅后添加新链接。单个成员视频或辅助 UP 主信息查询失败不触发整个来源失效；网络错误、限流和验证仍保留原重试策略。失败导入任务可通过关闭按钮清理，订阅保留失效说明。

### 曲库历史保留（2026-10-12）

已完成或已中断任务的关闭按钮调用服务器 dismiss 操作，永久删除对应队列记录；排队、运行和暂停状态受 SQL 条件保护。旧版本保存在浏览器 atlas-dismissed-tasks-* 及 atlas-dismissed-resource-job-v2 的关闭 ID，会在登录后的任务轮询前自动同步删除，失败保留记录并重试。删除任务不删除曲库结果、审计活动或资源核对记录。

资源检查（包括每日定时检查）同时读取视频主标题、分 P 标题及 CID。已保存的 CID 仍存在时，跟随该分 P 的新页码更新资源 URL，避免 UP 主调换 On/Off 顺序后错链；无旧 CID 或原 CID 已替换时检查当前页。主标题、分 P 标题、页码或 CID 变化时更新来源标题和显示标题，使用共享标题规则重新识别 On/Off Vocal，无法判断则标记未标注 Vocal；其余标签保留，来源信息未变时不覆盖人工标签。缺少标题信息或请求失败不会擦除已有标题和 Vocal 标签。

普通视频详情接口出现风控拒绝后，共享读取器在同一进程内记住该接口 30 分钟，后续视频直接使用签名详情，不再逐个重复请求已被拒绝的接口。到期只允许一个恢复探测，成功后恢复普通读取，仍被拒绝则重新等待 30 分钟；访客会话失效或备用读取失败不会清除普通接口的等待时间。每次实际请求仍遵守共享限速，连续 10 次成功后逐档恢复速度，不再受较早失败样本阻碍；连续三次风控拒绝仍冷却三分钟，冷却期间不会因在途成功而降档。任务游标与检查列表的存储方式不变，重启后从已提交进度继续。

所有历史快照写入统一由 history.mjs 管理。手动编辑及手动资源核对保留修改前版本；后台资源检查、搜索、导入、Vocal 标注及元数据同步共用数据库时间判断，最近 10 分钟已有快照时不再写入全量快照，限频跨进程及重启生效。曲库更新、任务进度与审计仍在原事务中实时保存。

API 服务启动及每分钟独立清理历史，按 saved_at 和 version 排序保留最新最多 100 份，同时将快照字段存储总量限制为 256MiB；至少保留最新一份。索引及数据库空闲页不包含在字段预算内。清理删除所有超额版本，使用独立事务和 advisory lock，不占用曲库写锁。过期同步基准沿用既有重新读取及冲突处理。

2026-10-12 恢复时，备份业务数据库（不包含过期历史）与拟保留的 92 份历史后，在停止应用写入期间使用事务内临时表、TRUNCATE 和回填回收历史文件空间；当前曲库版本及内容校验保持一致。恢复备份位于 /var/lib/pgsql/17/backups/history-recovery-20261012，业务备份为 business.dump，保留快照为 retained-history.copy.gz。

### 临时域名（2026-10-11）

当前入口为 https://nshiro.umi-cv.com ，备案中的 nicokara-atlas.com 暂不作为访问入口。该域名已有 Cloudflare HTTPS 代理，首页和 API 指向现有 ECS；同源登录参数校验通过。旧 Worker 入口临时跳转到此域名，保留路径和查询参数。

### 审阅修复（2026-10-12）

曲库写入支持 gzip 请求体：传输上限仍为 8MiB，解压后上限为 64MiB。浏览器对 1MiB 以上请求压缩；超限明确显示 413 并保留本机草稿。压缩、损坏压缩包及解压体积分别校验，不修改 Nginx 原有传输上限。

批量收藏通过 POST /api/favorites/batch，每批最多 500 项，由服务器会话确定所属账号，单条 SQL 保证每批原子性与幂等。客户端保留已成功批次，重试只发送剩余项。

本地启动服务对 /api 请求使用固定 ECS 上游代理，将线上会话 Cookie 映射为仅限本地开发的 HttpOnly、SameSite=Strict Cookie；仅接受 localhost/127.0.0.1 的同源请求。线上 Cookie 安全属性保持不变。允许列表中的跨源响应包含凭据许可。

server/http/review-fixes.pg-check.mjs 使用独立连接的 PostgreSQL 临时表，验证旧账号密码、会话、收藏不变及批量收藏隔离；不会写入真实账户表。普通部署不要添加 -ResetLegacyUsers。

### 正式域名恢复（2026-10-17）

ICP备案和公安备案已通过，主入口恢复为 https://nicokara-atlas.com ，页脚展示两项备案信息。HTTP 和 www 使用 308 跳转到主入口。临时域名 nshiro.umi-cv.com 及原 IP 入口由 server/legacy-entry-redirect.conf 重定向，旧 Cloudflare Worker 使用 wrangler.redirect.jsonc 发布 worker/legacy-redirect.js；均保留路径及查询参数。

先使用 scripts/deploy-ecs.ps1 发布，再通过 scripts/ecs-command.ps1 执行 scripts/activate-primary-domain.sh 激活旧源站跳转。激活前备份 Nginx 配置，检查失败自动恢复配置；保留 IP 证书的 ACME 验证路径。证书续期由 nicokara-certbot.timer 和原有 Nginx deploy hook 负责。

公网核验：正式域名首页、API、备案号和图标、canonical、同源登录参数校验通过；HTTP/www、临时域名 HTTPS 和 IP HTTPS 均 308 跳转到正式域名并保留路径和查询参数。域名证书覆盖根域名及 www，有效期至 2027-01-05。旧 Worker 已发布版本 0dc23299-af85-4e7e-93aa-aafea741537e；当前测试网络访问 workers.dev 连接失败，尚未完成公网跳转验证。

已知外部限制：临时域名的纯 HTTP 入口返回 Cloudflare 522，HTTPS 入口正常。该域名所属 umi-cv.com 区域不在现有 Cloudflare OAuth 账户可见区域内，需由该域名管理方启用 HTTP 到 HTTPS/正式域名的边缘跳转，或提供对应区域权限后处理。

### 关闭两个旧入口（2026-10-17）

按用户要求停用 nicokara-atlas.nsh1ro.workers.dev 和直接 IP 访问。两个 Wrangler 配置均设置 workers_dev=false、preview_urls=false，保留 Worker 代码供回滚。Nginx 对直接 IP 的 HTTP/HTTPS 应用请求返回 410，且不含 Location；仅 nshiro.umi-cv.com 的 Host 保留到正式域名的 308 跳转。保留 ACME 路径以维护临时域名代理使用的源站证书。此节取代前述 IP/Worker 跳转状态。
