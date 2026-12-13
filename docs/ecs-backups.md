# ECS PostgreSQL 备份与恢复

发布包内置[备份程序](../apps/server/src/operations/backup/backup.ts)、[恢复程序](../apps/server/src/operations/backup/restore.ts)、[恢复校验程序](../apps/server/src/operations/backup/restore-check.ts)，以及配套的 systemd 服务、定时器和数据库容器工具包装脚本（`ops/pg_dump`、`ops/pg_restore`）。主机上不需要单独安装 PostgreSQL 客户端工具，默认直接调用数据库容器里的 PostgreSQL 17 工具。

- **默认只做本地备份**：不依赖任何外部服务，导出后用 AES-256-GCM 加密并在本地回读校验，写入 `BACKUP_DIR`（默认 `/var/lib/nicokara-atlas/backups`），保留最近 30 份。
- **单盘风险**：只存本地且和数据库在同一块盘上时，磁盘故障会导致数据库和备份一起丢失；正式站点应配置远端存储。
- **远端可选**：通过独立环境文件 `/opt/nicokara-atlas/backup.env` 配置 `BACKUP_REMOTE=supabase`，在本地备份之外再分片上传到私有 Supabase 存储桶并逐片校验。
- **密钥保管**：密钥文件（默认 `/etc/nicokara-atlas/backup.key`）丢失后备份无法解密，请另存一份到安全位置，不要和备份文件放在一起，也不要纳入 Git。

## 安装与定时备份

### 1. 生成加密密钥

已有备份的主机请沿用原密钥，不要覆盖。新主机生成 32 字节十六进制密钥（`set -C` 防止覆盖已有文件）：

```sh
sudo mkdir -p /etc/nicokara-atlas
sudo sh -c 'set -C; umask 077; openssl rand -hex 32 > /etc/nicokara-atlas/backup.key'
```

### 2. 配置远端存储（可选）

不配置这一步时，备份只保存在本机目录。需要同步上传到 Supabase 存储桶时，创建独立的 `/opt/nicokara-atlas/backup.env`（root 所有、权限 `600`，不放进 `site.env`，站点进程拿不到备份凭据）：

```sh
sudo sh -c 'umask 077 && cat > /opt/nicokara-atlas/backup.env <<EOF
BACKUP_REMOTE=supabase
SUPABASE_URL=https://example.supabase.co
SUPABASE_SERVICE_KEY=CHANGE_ME
BACKUP_BUCKET=nicokara-ecs-backups
EOF'
sudoedit /opt/nicokara-atlas/backup.env
```

`BACKUP_REMOTE` 不设或留空表示只存本地；设为 `supabase` 启用 Supabase 上传（`BACKUP_BUCKET` 默认 `nicokara-ecs-backups`）；填其他值会在启动时立即报错。

### 3. 安装服务与定时器

`nicokara-atlas-backup.service` 通过 Docker 调用数据库容器里的 `pg_dump`，访问 Docker 套接字等同于 root 权限，因此服务以系统服务默认的 root 身份运行（已通过 `ProtectSystem=strict`、`ProtectHome=yes`、`PrivateTmp=yes`、`NoNewPrivileges=yes` 收紧其余权限）。

从当前发布包复制服务和定时器文件并启用：

```sh
sudo install -m 644 /opt/nicokara-atlas/current/ops/nicokara-atlas-backup.service \
  /opt/nicokara-atlas/current/ops/nicokara-atlas-backup.timer \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nicokara-atlas-backup.timer
```

定时器按主机时区每天 `03:00` 运行（`Persistent=yes`，关机期间错过的任务会在下次启动时补跑）。如需调整时间，运行 `sudo systemctl edit nicokara-atlas-backup.timer`。

### 4. 手动执行一次备份

```sh
sudo systemctl start nicokara-atlas-backup.service
sudo journalctl -u nicokara-atlas-backup -n 50 --no-pager
sudo cat /var/lib/nicokara-atlas/backups/status.json
```

检查 `status.json` 中的 `checkedAt` 与 `verified: true`。运行失败时服务状态为失败，`status.json` 仍保留上一次成功的记录。

### 需要覆盖服务配置的情况

使用 `sudo systemctl edit nicokara-atlas-backup.service` 添加覆盖项，保存后执行 `sudo systemctl daemon-reload`：

- **数据库 Compose 目录不是 `/opt/nicokara-atlas/db`**：覆盖 `Environment=BACKUP_COMPOSE_DIR=<实际目录>`。
- **修改了 `BACKUP_DIR`**：服务默认启用 `ProtectSystem=strict` 且仅通过 `StateDirectory` 放行 `/var/lib/nicokara-atlas/backups`；把 `BACKUP_DIR` 改到其他路径或挂载点时，除在 `backup.env` 中设置 `BACKUP_DIR` 外，还需加 `ReadWritePaths=<实际目录>`。
- **数据库不在容器里**：把 `Environment=PG_DUMP=<路径>`、`Environment=PG_RESTORE=<路径>` 覆盖为主机上的 PostgreSQL 17 工具，下文恢复和演练命令里的 `PG_RESTORE` 也换成同一路径。

## 环境变量

数据库连接从 `/opt/nicokara-atlas/site.env` 读取，远端凭据和备份选项放在 `/opt/nicokara-atlas/backup.env`。

| 变量                                   | 说明                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| `DATABASE_URL`                         | PostgreSQL 连接串（来自 `site.env`）                                            |
| `BACKUP_REMOTE`                        | 可选，留空只存本地，设为 `supabase` 时额外上传到私有 Supabase 存储桶            |
| `SUPABASE_URL`、`SUPABASE_SERVICE_KEY` | 启用 `supabase` 时必填，私有存储桶地址与服务密钥                                |
| `BACKUP_BUCKET`                        | 远端存储桶名，默认 `nicokara-ecs-backups`                                       |
| `BACKUP_DIR`                           | 本地加密备份与 `status.json` 目录，默认 `/var/lib/nicokara-atlas/backups`       |
| `BACKUP_KEY_FILE`                      | 32 字节十六进制 AES-256-GCM 密钥文件路径，默认 `/etc/nicokara-atlas/backup.key` |
| `BACKUP_COMPOSE_DIR`                   | 使用包内 `pg_dump`/`pg_restore` 包装脚本时，数据库 `compose.yaml` 所在目录      |
| `PG_DUMP`、`PG_RESTORE`                | 可选，`pg_dump` / `pg_restore` 17 可执行文件路径（默认从 `PATH` 查找）          |
| `RESTORE_DATABASE`                     | 仅恢复校验需要，须以 `atlas_restore_` 开头且不同于源库名                        |

## 恢复到空库

[恢复程序](../apps/server/src/operations/backup/restore.ts)会把备份恢复进 `DATABASE_URL` 指向的数据库：

- **备份来源**：未传参数时，配置了远端取远端最新一份（换机后本机没有 `status.json` 也可从桶里的完整清单恢复），未配置远端取本机 `BACKUP_DIR` 中最新一份；命令末尾可加一个位置参数指定某份本地备份文件，此时只使用该文件。
- **保护与回滚**：目标库的 `public` 模式只要已有表就会直接拒绝且不动现有数据，不提供强制覆盖开关；恢复在单个事务中执行，中途出错会整笔回滚，库保持为空。

操作步骤（若数据库 Compose 目录不是 `/opt/nicokara-atlas/db`，同步修改下方路径与 `BACKUP_COMPOSE_DIR`）：

1. 停止站点服务：

   ```sh
   sudo systemctl stop nicokara-atlas.service
   ```

2. 准备空库。新主机上数据库容器首次启动得到的就是空库，可直接跳到第 3 步。如果原库仍在，先删除并重建空库：

   ```sh
   (cd /opt/nicokara-atlas/db && sudo docker compose exec -T db dropdb -U postgres --if-exists atlas)
   (cd /opt/nicokara-atlas/db && sudo docker compose exec -T db createdb -U postgres -O atlas atlas)
   ```

3. 执行恢复（如需恢复较早的本地备份，在命令末尾追加该文件路径）：

   ```sh
   sudo systemd-run --wait --pipe --quiet --collect \
     -p WorkingDirectory=/opt/nicokara-atlas/current \
     -p EnvironmentFile=/opt/nicokara-atlas/site.env \
     -p EnvironmentFile=-/opt/nicokara-atlas/backup.env \
     -E BACKUP_COMPOSE_DIR=/opt/nicokara-atlas/db \
     -E PG_RESTORE=/opt/nicokara-atlas/current/ops/pg_restore \
     /opt/nicokara-atlas/node/bin/node server/dist/operations/backup/restore.js
   ```

   成功时输出一行 JSON，包含目标库名 `database` 和实际使用的 `localBackup` 或 `remoteBackup`；失败时输出 `Restore failed: …` 并以非零退出。

4. 重新启动站点并检查健康状态：

   ```sh
   sudo systemctl start nicokara-atlas.service
   curl -fsS http://127.0.0.1:8788/api/health
   ```

## 恢复演练

[恢复校验程序](../apps/server/src/operations/backup/restore-check.ts)与正式恢复共用选备份、校验清单顺序/大小/SHA-256 与 NKA1 加密认证、单事务 `pg_restore` 流程（分片清单与旧单对象备份均可读取），完成后清理临时密文和明文，并与线上库逐表比对。

因为是和线上库比对，备份之后这 15 张表若有写入就会报不一致，应在刚备份完、没有写入操作时执行（若数据库 Compose 目录不是 `/opt/nicokara-atlas/db`，同步修改路径与 `BACKUP_COMPOSE_DIR`）：

1. 创建临时库（库名须以 `atlas_restore_` 开头）：

   ```sh
   (cd /opt/nicokara-atlas/db && sudo docker compose exec -T db createdb -U postgres -O atlas atlas_restore_check)
   ```

2. 运行演练：

   ```sh
   sudo systemd-run --wait --pipe --quiet --collect \
     -p WorkingDirectory=/opt/nicokara-atlas/current \
     -p EnvironmentFile=/opt/nicokara-atlas/site.env \
     -p EnvironmentFile=-/opt/nicokara-atlas/backup.env \
     -E BACKUP_COMPOSE_DIR=/opt/nicokara-atlas/db \
     -E PG_RESTORE=/opt/nicokara-atlas/current/ops/pg_restore \
     -E RESTORE_DATABASE=atlas_restore_check \
     /opt/nicokara-atlas/node/bin/node server/dist/operations/backup/restore-check.js
   ```

3. 核对输出中的 `identical:true` 和 `restoredTables:15`。比对范围包括歌曲、资源、分类及其挂载、UP 主、操作日志、撤回记录（批次和逐字段结果）、用户账号（含管理员角色）、B 站绑定记录、收藏、收藏夹、资源偏好和数据库迁移记录。
4. 演练结束后删除临时库：

   ```sh
   (cd /opt/nicokara-atlas/db && sudo docker compose exec -T db dropdb -U postgres --if-exists atlas_restore_check)
   ```

## 保留与排查

- **保留数量**：本地目录与远端存储桶各自保留最近 30 份已完成的备份；远端失败的残留对象不计入该数量，检查桶占用时单独排查未完成上传。
- **失败表现**：备份失败时 `nicokara-atlas-backup.service` 状态为失败，`status.json` 仍保留上一次成功的记录；配置了远端但上传失败时，本次命令报错，已通过本地校验的加密归档仍保留在本机并可用于恢复。排查请看 `sudo journalctl -u nicokara-atlas-backup -n 100 --no-pager`。
- **分片与安全**：远端使用分片上传，无须提高存储桶单对象上限或公开存储桶；密钥、备份文件与临时输出不进 Git。
