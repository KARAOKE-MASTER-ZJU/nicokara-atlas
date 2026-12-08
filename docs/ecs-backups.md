# ECS PostgreSQL 备份与恢复

`nicokara-backup.timer` 每日运行 [server/backup.mjs](../apps/server/src/operations/backup/backup.ts)。备份凭据和 AES-256-GCM 密钥留在 ECS，Supabase 使用私有 bucket。手动启动时执行 `systemctl start --no-block nicokara-backup.service`，查看 `journalctl -u nicokara-backup.service` 和 `/var/lib/nicokara-atlas/backups/status.json`。

成功状态的 `checkedAt` 应对应本次备份。`verified:true` 表示本机解密可验证，远端分片和清单已下载并校验，不代表已恢复数据库。

## 验证恢复

[server/restore-check.mjs](../apps/server/src/operations/backup/restore-check.ts) 会用 `status.json` 找到备份，验证清单顺序、大小、SHA-256 和 NKA1 加密认证，再调用 `pg_restore`。支持分片清单和旧单对象备份。临时密文和明文不留在恢复目录。

1. 在源库所在的 PostgreSQL 实例预建一个与源库不同的空库，将 `RESTORE_DATABASE` 指向 `atlas_restore_...`。需要做逐表一致性校验时，备份和恢复验证期间停止对源库写入。
2. 在 ECS 解包目录运行 `node server/restore-check.mjs`，在源码仓库根目录运行 `pnpm run server:restore-check`。可通过 `PG_RESTORE` 指定兼容的 PostgreSQL 客户端。
3. 检查结果的 `identical:true`。命令逐表比较曲库（歌曲、资源、分类及其挂载、UP 主、操作日志）与账户、收藏、管理员共九张表，只写入恢复目标，不切换应用连接。完成验证后按运维流程处理测试库。

本机演练另建两个空的回环库，分别配置 `ATLAS_TEST_DATABASE_URL`（`atlas_test_...`）和 `RESTORE_DATABASE`（`atlas_restore_test_...`）。需要时指定 `PG_DUMP`、`PG_RESTORE`。

```sh
pnpm run build:server
node --env-file=.env.test.local apps/server/test/db/backup-restore.pg-check.mjs
```

该检查使用合成数据和模拟对象存储，按 `schema.sql` 建表，执行真正的 dump、加密、恢复及九表比较，不读取继承的生产 `DATABASE_URL`。

## 保留与排查

最近 30 份已完成的备份及其分片会保留；失败的残留对象不计入该数量。检查 bucket 占用时单独排查未完成上传。密钥、备份与临时输出不进 Git。旧单对象备份超过桶大小上限的故障发生于 2026 年 10 月，当前使用分片上传，无须提高对象上限或公开 bucket。
