# ECS 后端与运维

本机开发入口见[开发说明](../../DEVELOP.md#本机后端与配置)。修改 API 看 [Fastify 路由](src/http/routes/)，维护曲库写入看[曲库模块](src/modules/catalog/)，修改数据库连接或 B 站限速看[基础设施](src/infra/)。修改数据库请按[新增迁移步骤](../../DEVELOP.md#新增数据库迁移)操作。直接用 Node 运行仓库中的服务端命令前执行 `pnpm run build:server`。仓库编译输出为 `apps/server/dist/`。ECS 保留下面的包内入口路径，发布包已编译，可直接启动。

| 运行项                            | ECS 包内入口                                    | 源码                                     |
| --------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| 主 API，Nginx 转发至回环端口 8788 | `server/index.mjs`，服务 `nicokara-ecs`         | [main.ts](src/main.ts)                   |
| PostgreSQL 加密备份与恢复验证     | `server/backup.mjs`、`server/restore-check.mjs` | [备份与恢复命令](src/operations/backup/) |

订阅扫描、失效检查和给企划导入建任务都在主进程的后台循环里跑（`READ_ONLY=true` 时不跑）。企划导入与人声检测是独立的工作程序（[apps/importer](../importer/)、[apps/vocal-worker](../vocal-worker/README.md)），不在发布包里，systemd 服务见 [ops/workers](../../ops/workers/README.md)。发布时部署脚本会停用旧的 `nicokara-scheduler`、`nicokara-vocal` 和 `nicokara-bandori/llfans/fuji` 定时器。

## 发布与回滚

用容器部署或更换镜像版本，见 [Docker Compose 部署步骤](../../ops/docker/README.md)。

首次部署前，在目标库执行 `SELECT current_setting('server_version'), current_setting('server_encoding'), to_regcollation('pg_catalog."und-x-icu"');`。分类名判重需要 UTF8 编码和 ICU 根区域排序规则。最后一列为空时，先选择支持 ICU 的 PostgreSQL 构建。

发布包随附完整的 `server/migrations/`。先启动可写实例执行尚未应用的迁移，再启动 `READ_ONLY=true` 的实例。迁移失败时，从主进程日志读取文件名和数据库错误。解决问题后重启，服务从失败的那份继续。

Windows PowerShell 的 `pnpm run deploy:check` 只在本机构建和打包。其他平台可按[开发说明的本地打包命令](../../DEVELOP.md#本地验证-ecs-打包)生成同形态产物。独立验包在仓库和 pnpm store 外解包，使用测试数据库。Node 24.19.0 可用 `node --no-experimental-strip-types server/index.mjs` 核对编译产物，无须带 TS 编译器。

获准发布后使用现有 `pnpm run deploy`。它把包解到 `/opt/nicokara-atlas/releases/`，原子切换 `/opt/nicokara-atlas/current`，检查 `/api/health`。切换版本时沿用现有账号、环境文件和数据库。健康检查失败时，部署脚本切回旧链接并尝试启动服务。

若数据库已执行旧包缺少的迁移，旧包会拒绝启动，日志列出缺少的文件。此时部署包含这些迁移的修正版。确需退回旧结构时，先评估备份之后的写入，再按[备份与恢复说明](../../docs/ecs-backups.md)处理。演练时使用独立 PostgreSQL、合成账号和两份发布包，检查升级后的读写及旧包的启动结果。

| 运维文件                   | 位置                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 应用环境                   | `/etc/nicokara-atlas/app.env`                                                                                                  |
| 备份凭据与密钥             | `/etc/nicokara-atlas/supabase.env`、`/etc/nicokara-atlas/backup.key`                                                           |
| 本机加密备份、最近成功状态 | `/var/lib/nicokara-atlas/backups/`、其中的 `status.json`                                                                       |
| 站点 Nginx 配置            | [domain-https.conf](../../ops/ecs/nginx/domain-https.conf)、[domain-top-https.conf](../../ops/ecs/nginx/domain-top-https.conf) |

线上出现问题时，先用 `journalctl -u nicokara-ecs` 查主进程。检查发布后根页和实际哈希资产可达，不把环境文件打印到日志。旧站跳转仍在，历史 Supabase 曲库不作为回滚数据库。

## 备份、恢复与检查

查看 `journalctl -u nicokara-backup.service` 和 `status.json` 的 `checkedAt`、`verified`。恢复验证需要预先创建与源库不同的空库，且比较期间没有其他写入。步骤和测试命令见[备份说明](../../docs/ecs-backups.md)。自动化测试见[测试说明](../../tests/README.md)。

## 历史记录

以下记录只用于追溯当时的部署、数据和验收。当前操作以本页前半部分为准。

### .top 域名配置（2026-10-08，等待备案）

`nicokara-atlas.top` 与 `www.nicokara-atlas.top` 的公开 A 记录均已确认指向 `47.114.43.254`。已添加 `/etc/nginx/conf.d/nicokara-top.conf`，当前为 `server/domain-top-http.conf` 的 ACME 验证配置，其他请求返回 503，Nginx 语法检查和重载成功。

公网实际返回阿里云 Beaver 的 403，页面标题为 `Non-compliance ICP Filing`。Let's Encrypt 对两个域名的 HTTP-01 验证均因 403 失败，尚未签发 `.top` 证书，也尚未启用其 HTTPS 配置。原有 `.com` 和 IP 配置未改动。

完成该域名的 ICP 备案或阿里云接入备案、解除公网拦截后，执行 `scripts/ecs-command.ps1 -CommandFile outputs/configure-domain-top.sh -Timeout 180`，签发 `nicokara-top` 证书并加载 `server/domain-top-https.conf`。启用后需验证根域名首页、API、HTTP/www 跳转和证书；续期使用现有 certbot timer 与 Nginx deploy hook。

### 曲库历史保留（2026-10-12）

API 服务启动及每分钟独立清理历史，按 saved_at 和 version 排序保留最新最多 100 份，同时将快照字段存储总量限制为 256MiB；至少保留最新一份。索引及数据库空闲页不包含在字段预算内。清理删除所有超额版本，使用独立事务和 advisory lock，不占用曲库写锁。过期同步基准沿用既有重新读取及冲突处理。

2026-10-12 恢复时，备份业务数据库（不包含过期历史）与拟保留的 92 份历史后，在停止应用写入期间使用事务内临时表、TRUNCATE 和回填回收历史文件空间；当前曲库版本及内容校验保持一致。恢复备份位于 /var/lib/pgsql/17/backups/history-recovery-20261012，业务备份为 business.dump，保留快照为 retained-history.copy.gz。

### 临时域名（2026-10-11）

当前入口为 https://nshiro.umi-cv.com ，备案中的 nicokara-atlas.com 暂不作为访问入口。该域名已有 Cloudflare HTTPS 代理，首页和 API 指向现有 ECS；同源登录参数校验通过。旧 Worker 入口临时跳转到此域名，保留路径和查询参数。

### 审阅修复（2026-10-12）

曲库写入支持 gzip 请求体：传输上限仍为 8MiB，解压后上限为 64MiB。浏览器对 1MiB 以上请求压缩；超限明确显示 413 并保留本机草稿。压缩、损坏压缩包及解压体积分别校验，不修改 Nginx 原有传输上限。

批量收藏通过 POST /api/favorites/batch，每批最多 500 项，由服务器会话确定所属账号，单条 SQL 保证每批原子性与幂等。客户端保留已成功批次，重试只发送剩余项。

本地启动服务对 /api 请求使用固定 ECS 上游代理，将线上会话 Cookie 映射为仅限本地开发的 HttpOnly、SameSite=Strict Cookie；仅接受 localhost/127.0.0.1 的同源请求。线上 Cookie 安全属性保持不变。允许列表中的跨源响应包含凭据许可。

### 正式域名恢复（2026-10-17）

ICP备案和公安备案已通过，主入口恢复为 https://nicokara-atlas.com ，页脚展示两项备案信息。HTTP 和 www 使用 308 跳转到主入口。临时域名 nshiro.umi-cv.com 及原 IP 入口由 server/legacy-entry-redirect.conf 重定向，旧 Cloudflare Worker 使用 wrangler.redirect.jsonc 发布 worker/legacy-redirect.js；均保留路径及查询参数。

先使用 scripts/deploy-ecs.ps1 发布，再通过 scripts/ecs-command.ps1 执行 scripts/activate-primary-domain.sh 激活旧源站跳转。激活前备份 Nginx 配置，检查失败自动恢复配置；保留 IP 证书的 ACME 验证路径。证书续期由 nicokara-certbot.timer 和原有 Nginx deploy hook 负责。

公网核验：正式域名首页、API、备案号和图标、canonical、同源登录参数校验通过；HTTP/www、临时域名 HTTPS 和 IP HTTPS 均 308 跳转到正式域名并保留路径和查询参数。域名证书覆盖根域名及 www，有效期至 2027-01-05。旧 Worker 已发布版本 0dc23299-af85-4e7e-93aa-aafea741537e；当前测试网络访问 workers.dev 连接失败，尚未完成公网跳转验证。

已知外部限制：临时域名的纯 HTTP 入口返回 Cloudflare 522，HTTPS 入口正常。该域名所属 umi-cv.com 区域不在现有 Cloudflare OAuth 账户可见区域内，需由该域名管理方启用 HTTP 到 HTTPS/正式域名的边缘跳转，或提供对应区域权限后处理。

### 关闭两个旧入口（2026-10-17）

按用户要求停用 nicokara-atlas.nsh1ro.workers.dev 和直接 IP 访问。两个 Wrangler 配置均设置 workers_dev=false、preview_urls=false，保留 Worker 代码供回滚。Nginx 对直接 IP 的 HTTP/HTTPS 应用请求返回 410，且不含 Location；仅 nshiro.umi-cv.com 的 Host 保留到正式域名的 308 跳转。保留 ACME 路径以维护临时域名代理使用的源站证书。此节取代前述 IP/Worker 跳转状态。

2026-12-11 已从仓库删除 Worker 代码和配置，需要时从 Git 历史取回。

2026-12-11 已移除 Supabase 迁移 SQL、旧库导出、DNS 配置、安全组放行和主域名切换脚本，需要复查时可从 Git 历史取回。
