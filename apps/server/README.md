# ECS 后端与运维

本机开发入口见[开发说明](../../DEVELOP.md#本机后端与配置)。修改 API 看 [Fastify 路由](src/http/routes/)，维护曲库写入看[曲库模块](src/modules/catalog/)，修改数据库连接或 B 站限速看[基础设施](src/infra/)。修改数据库请按[新增迁移步骤](../../DEVELOP.md#新增数据库迁移)操作。直接用 Node 运行仓库中的服务端命令前执行 `pnpm run build:server`。仓库编译输出为 `apps/server/dist/`。

| 运行项                        | 源码                                     |
| ----------------------------- | ---------------------------------------- |
| 站点 API 与静态文件           | [main.ts](src/main.ts)                   |
| PostgreSQL 加密备份与恢复验证 | [备份与恢复命令](src/operations/backup/) |

订阅扫描、失效检查和企划导入任务调度在可写站点的后台运行。`READ_ONLY=true` 时这些任务暂停。企划导入和人声检测是独立的工作程序（[企划导入](../importer/)、[人声检测](../vocal-worker/README.md)），安装步骤见 [systemd 服务说明](../../ops/workers/README.md)。

## 发布与回滚

首次部署、升级与回滚请按 [发布包部署说明](../../ops/package/README.md) 操作。

首次部署时，在目标库执行 `SELECT current_setting('server_version'), current_setting('server_encoding'), to_regcollation('pg_catalog."und-x-icu"');`。分类名判重需要 UTF8 编码和 ICU 根区域排序规则。最后一列为空时，请选择支持 ICU 的 PostgreSQL 构建。

先启动可写站点执行迁移，再启动 `READ_ONLY=true` 的实例。迁移失败时，运行 `journalctl -u nicokara-atlas -n 100 --no-pager` 查看文件名和数据库错误。解决问题后重新启动服务，迁移会从失败的文件继续。

回滚时，若旧版本缺少数据库已经执行的迁移，日志会列出缺少的文件。此时部署包含这些迁移的修正版。若需恢复旧结构，先核对备份之后的写入，再按[备份与恢复步骤](../../docs/ecs-backups.md)操作。

## 备份、恢复与检查

备份默认只存本地，可在 `/opt/nicokara-atlas/backup.env` 开启远端存储。日志看 `journalctl -u nicokara-atlas-backup`，结果看备份目录下 `status.json` 的 `checkedAt`、`verified`。定时任务安装、恢复到空库和恢复演练（须在独立空库且比较期间无写入时运行）见 [备份与恢复说明](../../docs/ecs-backups.md)。自动化测试见[测试说明](../../tests/README.md)。
