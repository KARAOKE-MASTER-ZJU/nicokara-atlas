# ECS PostgreSQL 备份与恢复

`nicokara-backup.timer` 每日运行 [server/backup.mjs](../apps/server/src/operations/backup/backup.ts)。备份凭据和 AES-256-GCM 密钥留在 ECS，Supabase 使用私有 bucket。手动启动时执行 `systemctl start --no-block nicokara-backup.service`，查看 `journalctl -u nicokara-backup.service` 和 `/var/lib/nicokara-atlas/backups/status.json`。

成功状态的 `checkedAt` 应对应本次备份。`verified:true` 表示本机解密可验证，远端分片和清单已下载并校验，不代表已恢复数据库。

## Docker Compose

在 ECS 的 `/opt/nicokara-atlas/compose` 目录运行本节命令。在 `.env` 填写 `SUPABASE_URL`、`SUPABASE_SERVICE_KEY`，私有存储桶默认为 `nicokara-ecs-backups`，可通过 `BACKUP_BUCKET` 更改。

`BACKUP_DIR` 和 `BACKUP_KEY_FILE` 分别指定主机上的备份目录和密钥文件。容器用户（UID 1000）需要能写入目录、读取密钥。已有备份的主机请沿用原密钥。新机器可按默认路径创建目录和密钥，并将密钥另存一份供恢复使用。

```sh
sudo install -d -m 700 -o 1000 -g 1000 /var/lib/nicokara-atlas/backups
sudo mkdir -p /etc/nicokara-atlas
sudo sh -c 'set -C; umask 077; openssl rand -hex 32 > /etc/nicokara-atlas/backup.key'
sudo chown 1000:1000 /etc/nicokara-atlas/backup.key
sudo chmod 400 /etc/nicokara-atlas/backup.key
```

手动备份运行 `docker compose run --rm -T backup`，再核对备份目录中的 `status.json`。

### 切换旧定时器

保留 `nicokara-backup.timer` 原有的执行时间。运行 `sudo systemctl edit nicokara-backup.service`，填入以下内容。服务账号需要能读取 Compose 目录的 `.env` 并运行 Docker。

```ini
[Service]
Type=oneshot
WorkingDirectory=/opt/nicokara-atlas/compose
EnvironmentFile=
ExecStart=
ExecStart=/usr/bin/docker compose run --rm -T backup
```

运行 `sudo systemctl daemon-reload` 和 `sudo systemctl start nicokara-backup.service`。通过 `journalctl -u nicokara-backup.service` 核对结果后，执行 `sudo systemctl enable --now nicokara-backup.timer`。

### 恢复到空库

在维护窗口暂停其他对源库的写入。以下命令停掉站点并做一份新备份，在同一个 PostgreSQL 实例创建演练库，再用站点镜像恢复和比对。命令结束时重新启动站点。

```sh
(
  set -e
  restore=atlas_restore_$(date +%Y%m%d_%H%M%S)
  docker compose stop web
  trap 'docker compose up -d --wait web' EXIT
  docker compose run --rm -T backup
  docker compose exec -T db createdb -U postgres -O atlas "$restore"
  docker compose run --rm -T -e RESTORE_DATABASE="$restore" backup node server/dist/operations/backup/restore-check.js
)
```

## 验证恢复

[server/restore-check.mjs](../apps/server/src/operations/backup/restore-check.ts) 会用 `status.json` 找到备份，验证清单顺序、大小、SHA-256 和 NKA1 加密认证，再调用 `pg_restore`。支持分片清单和旧单对象备份。临时密文和明文不留在恢复目录。

1. 在源库所在的 PostgreSQL 实例预建一个与源库不同的空库，将 `RESTORE_DATABASE` 指向 `atlas_restore_...`。需要做逐表一致性校验时，备份和恢复验证期间停止对源库写入。
2. 在 ECS 解包目录运行 `node server/restore-check.mjs`，在源码仓库根目录运行 `pnpm run server:restore-check`。可通过 `PG_RESTORE` 指定兼容的 PostgreSQL 客户端。
3. 确认结果为 `identical:true`，`restoredTables` 是实际比对的表数。比对范围包括歌曲、资源、分类及其挂载、UP 主、操作日志、撤回记录（批次和逐字段结果）、用户账号（含管理员角色）、B 站绑定记录、收藏、收藏夹、资源偏好和数据库迁移记录。先验明恢复库与备份时的版本一致，再用新版服务补跑后续迁移。验证命令向恢复库写入数据，应用继续连接源库。完成验证后按运维流程处理测试库。

## 保留与排查

最近 30 份已完成的备份及其分片会保留；失败的残留对象不计入该数量。检查 bucket 占用时单独排查未完成上传。密钥、备份与临时输出不进 Git。旧单对象备份超过桶大小上限的故障发生于 2026 年 10 月，当前使用分片上传，无须提高对象上限或公开 bucket。
