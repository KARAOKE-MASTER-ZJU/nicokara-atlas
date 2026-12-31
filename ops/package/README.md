# 用发布包部署站点

推送 `v*` 标签后，GitHub Releases 会附带站点发布包 `nicokara-atlas-<版本>.tar.gz`、企划导入发布包 `nicokara-importer-<版本>.tar.gz`、人声检测发布包 `nicokara-vocal-worker-<版本>.tar.gz`（两个工作程序的部署见 [工作程序部署说明](../workers/README.md)）和包含三份校验值的 `SHA256SUMS`。也可以在仓库根目录运行 `ops/package/build.sh [版本]` 本地构建站点包，产物在 `outputs/site-package/<版本>/`。

发布包内自带构建好的后端、前端和 `ops/` 目录（站点与数据库配置、`switch.sh`、`nginx.conf`，以及备份服务、定时器和 `pg_dump`/`pg_restore` 包装脚本），服务器上不需要克隆仓库，也不需要安装 pnpm 或编译依赖。

## 首次部署

需要一台已安装 Docker（含 Compose 插件）、Nginx、Certbot、`curl`、`tar` 和 `sha256sum` 的 Linux 主机。以下以 `/opt/nicokara-atlas` 为安装目录。

### 1. 准备发布包和 Node

新建或进入一个临时工作目录，从 GitHub Releases 下载发布包和 `SHA256SUMS`，校验并解出其中的 `ops/`（「首次部署」后续命令均在此目录执行；本机不部署哪个工作程序就省略对应那一行）：

```sh
VERSION=<版本>
BASE="https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas/releases/download/${VERSION}"
curl -fsSLO "${BASE}/nicokara-atlas-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/nicokara-importer-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/nicokara-vocal-worker-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/SHA256SUMS"
sha256sum -c --ignore-missing SHA256SUMS
tar -xzf "nicokara-atlas-${VERSION}.tar.gz" ops
```

安装与仓库根目录 [`.node-version`](../../.node-version) 一致的 Node 到 `/opt/nicokara-atlas/node`（ARM 主机将 `linux-x64` 换成 `linux-arm64`）：

```sh
NODE_VERSION=24.19.0
curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"
sudo mkdir -p /opt/nicokara-atlas/node
sudo tar -xJf "node-v${NODE_VERSION}-linux-x64.tar.xz" --strip-components=1 -C /opt/nicokara-atlas/node
sudo chmod -R a+rX /opt/nicokara-atlas/node
/opt/nicokara-atlas/node/bin/node -v
```

### 2. 启动数据库

将包里的 `ops/compose.yaml` 和 `ops/init-db.sql` 复制到 `/opt/nicokara-atlas/db/`，并用 `openssl rand -hex 32` 分别生成数据库超级用户密码（`POSTGRES_PASSWORD`）和站点连接密码（`ATLAS_DB_PASSWORD`）：

```sh
sudo mkdir -p /opt/nicokara-atlas/db
sudo install -m 644 ops/compose.yaml ops/init-db.sql /opt/nicokara-atlas/db/
```

创建 `/opt/nicokara-atlas/db/.env`（权限设为 `600`）。`POSTGRES_DATA_DIR` 指定主机上的数据目录，首次部署请选择空目录，容器首次启动时会自动执行 `init-db.sql` 创建 `atlas` 角色并赋权：

```sh
sudo sh -c 'umask 077 && cat > /opt/nicokara-atlas/db/.env <<EOF
POSTGRES_DATA_DIR=/var/lib/nicokara-atlas/postgres
POSTGRES_PASSWORD=CHANGE_ME_SUPERUSER
ATLAS_DB_PASSWORD=CHANGE_ME_ATLAS
EOF'
sudoedit /opt/nicokara-atlas/db/.env
```

启动 PostgreSQL 并等待就绪（默认监听 `127.0.0.1:5432`，如需调整可在 `.env` 中设置 `DB_HOST`、`DB_PORT`）：

```sh
(cd /opt/nicokara-atlas/db && sudo docker compose up -d --wait db)
```

### 3. 写环境文件并安装服务

复制示例环境文件到 `/opt/nicokara-atlas/site.env`（仅 root 可读；systemd 在切换为 `DynamicUser=yes` 前读取 `EnvironmentFile`）：

```sh
sudo install -m 600 ops/site.env.example /opt/nicokara-atlas/site.env
sudoedit /opt/nicokara-atlas/site.env
```

按实际环境修改：

- `DATABASE_URL`：将密码改为上一步设置的 `ATLAS_DB_PASSWORD`；如果改了 `DB_PORT` 同步调整端口。
- `ALLOWED_ORIGINS`：填写站点的正式 HTTPS 来源，例如 `https://atlas.example.org`。
- `LISTEN_HOST`、`PORT`：默认 `127.0.0.1` 和 `8788`，由本机 Nginx 反向代理。
- `BILIBILI_MIN_LEVEL`：绑定 B 站账号的最低等级，默认 `3`，设为 `0` 关闭等级要求。
- `CATALOG_DELTA_MAX_CHANGES`：网页增量同步最多跨越的改动条数，落后更多时整份重读曲库，默认 `10000`。
- `KTV_ROOM_IDLE_HOURS`：KTV 房间多少小时没有动静后，点歌前要用户再确认一次房间，默认 `2`。

安装 systemd 服务并设为开机自启，再用 `switch.sh` 部署首个版本：

```sh
sudo install -m 644 ops/nicokara-atlas.service /etc/systemd/system/nicokara-atlas.service
sudo systemctl daemon-reload
sudo systemctl enable nicokara-atlas.service
sudo sh ops/switch.sh "./nicokara-atlas-${VERSION}.tar.gz"
```

`switch.sh` 会自动校验 `SHA256SUMS`、解压到 `/opt/nicokara-atlas/releases/<版本>`、将 `/opt/nicokara-atlas/current` 指向该版本、启动 `nicokara-atlas.service`，并等待 `/api/health` 返回正常。

### 4. 配置 Nginx 和 HTTPS

> **登录前必须先配好 HTTPS。** 站点登录 Cookie 使用 `__Host-` 前缀并带 `Secure` 属性，浏览器只在 HTTPS 下保存和发送；在 HTTP 下注册或登录后无法保持登录状态。

安装 [Nginx 示例](nginx.conf)（发布包内为 `ops/nginx.conf`），把 `atlas.example.org` 替换为实际域名（若 `site.env` 中修改了 `PORT`，同步调整 `proxy_pass`），然后重载 Nginx 并用 Certbot 申请证书、开启自动跳转 HTTPS：

```sh
sudo install -m 644 ops/nginx.conf /etc/nginx/conf.d/nicokara-atlas.conf
sudoedit /etc/nginx/conf.d/nicokara-atlas.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx --redirect -d atlas.example.org
curl -fsS https://atlas.example.org/api/health
```

## 设管理员

先通过 HTTPS 打开站点注册账号，再在服务器上用注册时的用户名执行：

```sh
sudo /opt/nicokara-atlas/node/bin/node \
  --env-file=/opt/nicokara-atlas/site.env \
  /opt/nicokara-atlas/current/server/dist/main.js \
  role "你的用户名" admin
```

刷新网页即可使用管理功能。最后一个参数也可以是 `trusted`（受信任账号）或 `user`（普通账号），更改立即生效。之后的管理员可以在用户管理页设置；取消管理员身份仍需用上述命令。

## 升级

从 GitHub Releases 下载新版本的发布包和 `SHA256SUMS` 到同一目录（Release 说明里会分别列出「企划导入：`<标记>`」和「人声检测：`<标记>`」；本机不跑某个工作程序，或对应标记与本机 `/opt/nicokara-importer/current`、`/opt/nicokara-vocal-worker/current` 一致时，可省略对应那一行并跳过该程序升级）：

```sh
VERSION=<版本>
BASE="https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas/releases/download/${VERSION}"
curl -fsSLO "${BASE}/nicokara-atlas-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/nicokara-importer-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/nicokara-vocal-worker-${VERSION}.tar.gz"
curl -fsSLO "${BASE}/SHA256SUMS"
```

切换前可先对比新包里的 `ops/` 与当前运行版本的 `/opt/nicokara-atlas/current/ops`，确认部署脚本或服务文件是否有变动：

```sh
(
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  tar -xzf "nicokara-atlas-${VERSION}.tar.gz" -C "$tmp" ops
  diff -ru /opt/nicokara-atlas/current/ops "$tmp/ops"
)
```

执行切换（如果新版本改动了 `ops/switch.sh` 本身，先从新包里解出 `ops/switch.sh` 再运行）：

```sh
sudo sh /opt/nicokara-atlas/current/ops/switch.sh "./nicokara-atlas-${VERSION}.tar.gz"
```

`switch.sh` 会自动完成：

- 校验 `SHA256SUMS` 并解压到 `/opt/nicokara-atlas/releases/<版本>`；
- 若本机已安装 `nicokara-atlas-backup.service`，在切换前先执行一次数据库备份，备份失败则中止且不切换版本（未安装备份服务时打印提示后继续）；
- 切换软链接、重启服务并等待健康检查通过（最多约 20 秒），失败时自动切回上一个版本并重启；
- 切换成功后清理 `/opt/nicokara-atlas/releases/` 下的旧版本，只保留最近 5 个（当前版本和刚切换前的版本不会被删除）。

如果对比发现以下文件有变动，需手动同步：

- `nicokara-atlas.service`、`nicokara-atlas-backup.service`、`nicokara-atlas-backup.timer`：复制到 `/etc/systemd/system/` 并执行 `sudo systemctl daemon-reload`（站点服务文件有变时再重启站点）。
- `compose.yaml`：复制到 `/opt/nicokara-atlas/db/` 并重新应用 Compose 配置。
- `nginx.conf`：核对差异并同步到 `/etc/nginx/conf.d/nicokara-atlas.conf`，执行 `sudo nginx -t && sudo systemctl reload nginx`。

## 回滚

查看当前运行版本与保留的最近版本（`switch.sh` 切换成功后只保留最近 5 个版本）：

```sh
ls -l /opt/nicokara-atlas/current /opt/nicokara-atlas/releases
```

切回旧版本有两种方式：

- 若要回滚的版本仍在 `/opt/nicokara-atlas/releases/<旧版本>`（最近 5 个版本内），直接切回软链接并重启服务：

  ```sh
  sudo ln -sfn releases/<旧版本> /opt/nicokara-atlas/current
  sudo systemctl restart nicokara-atlas.service
  curl -fsS http://127.0.0.1:8788/api/health
  ```

- 若旧版本已被清理（或手上已有旧版本发布包及对应的 `SHA256SUMS`），可重新下载对应版本并对其运行 `switch.sh`。

如果新版本已经执行过旧版本不认识的数据库迁移，旧版服务会在启动校验时拒绝启动；此时应部署包含这些迁移的修正版。

## 备份

发布包自带每日定时备份的 systemd 服务（`ops/nicokara-atlas-backup.service`、`ops/nicokara-atlas-backup.timer`）和数据库容器工具包装脚本（`ops/pg_dump`、`ops/pg_restore`），每天在本机生成加密备份并保留最近 30 份。安装、异地存放、手动备份、恢复到空库和恢复演练步骤见 [备份与恢复说明](../../docs/ecs-backups.md)。

## 看日志

查看站点服务状态与日志：

```sh
sudo systemctl status nicokara-atlas.service
sudo journalctl -u nicokara-atlas.service -n 100 --no-pager
sudo journalctl -u nicokara-atlas.service -f
```

查看数据库容器状态与日志：

```sh
(cd /opt/nicokara-atlas/db && sudo docker compose ps)
(cd /opt/nicokara-atlas/db && sudo docker compose logs --tail=100 db)
```
