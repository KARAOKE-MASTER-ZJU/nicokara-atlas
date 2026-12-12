# ECS PostgreSQL 备份与恢复

[备份程序](../apps/server/src/operations/backup/backup.ts)与[恢复校验程序](../apps/server/src/operations/backup/restore-check.ts)仍在仓库中（对应脚本 `pnpm server:backup`、`pnpm server:restore-check`），备份加密后上传到私有 Supabase 存储桶。发布包部署下的定时备份尚未安排，待单独接入后补充部署与恢复命令。

## 运行要求

运行备份或恢复校验需要 PostgreSQL 17 的 `pg_dump` 与 `pg_restore`（默认路径 `/usr/pgsql-17/bin/pg_dump` 和 `/usr/pgsql-17/bin/pg_restore`，可通过 `PG_DUMP`、`PG_RESTORE` 指定），以及以下环境变量：

| 变量                                   | 说明                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| `DATABASE_URL`                         | PostgreSQL 连接串                                                               |
| `SUPABASE_URL`、`SUPABASE_SERVICE_KEY` | 私有 Supabase 存储桶地址与服务密钥                                              |
| `BACKUP_BUCKET`                        | 存储桶名，默认 `nicokara-ecs-backups`                                           |
| `BACKUP_DIR`                           | 本地备份与 `status.json` 目录，默认 `/var/lib/nicokara-atlas/backups`           |
| `BACKUP_KEY_FILE`                      | 32 字节十六进制 AES-256-GCM 密钥文件路径，默认 `/etc/nicokara-atlas/backup.key` |
| `PG_DUMP`、`PG_RESTORE`                | 可选，指定 `pg_dump` / `pg_restore` 17 的可执行文件路径                         |
| `RESTORE_DATABASE`                     | 仅恢复校验需要，须以 `atlas_restore_` 开头且不同于源库名                        |

## 验证恢复

[恢复校验程序](../apps/server/src/operations/backup/restore-check.ts)从 `status.json` 找到备份，验证清单顺序、大小、SHA-256 和 NKA1 加密认证，再执行 `pg_restore`。分片清单和旧单对象备份都可以恢复。校验完成后会清理临时密文和明文。

核对输出中的 `identical:true` 和实际比对的表数 `restoredTables`。比对范围包括歌曲、资源、分类及其挂载、UP 主、操作日志、撤回记录（批次和逐字段结果）、用户账号（含管理员角色）、B 站绑定记录、收藏、收藏夹、资源偏好和数据库迁移记录。先确认恢复结果与备份时的版本一致，再用新版站点执行后续迁移。演练结束后按运维流程处理验证库。

## 保留与排查

最近 30 份已完成的备份及其分片会保留；失败的残留对象不计入该数量。检查 bucket 占用时单独排查未完成上传。密钥、备份与临时输出不进 Git。旧单对象备份超过桶大小上限的故障发生于 2026 年 10 月，当前使用分片上传，无须提高对象上限或公开 bucket。
