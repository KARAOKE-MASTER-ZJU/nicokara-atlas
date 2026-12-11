# ECS PostgreSQL 备份与恢复

ECS 上的 `nicokara-backup.timer` 每日通过 Compose 的 `backup` 服务运行[备份程序](../apps/server/src/operations/backup/backup.ts)。凭据与 AES-256-GCM 密钥保存在 ECS，备份上传到私有 Supabase 存储桶。手动触发定时任务时，运行 `systemctl start --no-block nicokara-backup.service`，使用 `journalctl -u nicokara-backup.service` 查看日志。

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

手动备份运行 `docker compose run --rm -T backup`。检查主机上 `BACKUP_DIR` 下的 `status.json`，确认 `checkedAt` 是本次备份时间。`verified:true` 表示本地解密成功，远端分片和清单也已下载并通过校验。要比对恢复后的数据，请执行下方恢复演练。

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

[恢复校验程序](../apps/server/src/operations/backup/restore-check.ts)从 `status.json` 找到备份，验证清单顺序、大小、SHA-256 和 NKA1 加密认证，再执行 `pg_restore`。分片清单和旧单对象备份都可以恢复。校验完成后会清理临时密文和明文。

核对输出中的 `identical:true` 和实际比对的表数 `restoredTables`。比对范围包括歌曲、资源、分类及其挂载、UP 主、操作日志、撤回记录（批次和逐字段结果）、用户账号（含管理员角色）、B 站绑定记录、收藏、收藏夹、资源偏好和数据库迁移记录。先确认恢复结果与备份时的版本一致，再用新版站点执行后续迁移。演练结束后按运维流程处理验证库。

## 保留与排查

最近 30 份已完成的备份及其分片会保留；失败的残留对象不计入该数量。检查 bucket 占用时单独排查未完成上传。密钥、备份与临时输出不进 Git。旧单对象备份超过桶大小上限的故障发生于 2026 年 10 月，当前使用分片上传，无须提高对象上限或公开 bucket。
