# 在 ECS 上用 Docker Compose 部署站点

本机构建需要 Docker Buildx。在仓库根目录运行 `docker buildx build --load -t nicokara-atlas:local .`。

## 选择镜像版本

推送到 `main` 分支或推送 `v*` 标签时，GitHub Actions 会在冒烟测试通过后将镜像发布到 `ghcr.io/karaoke-master-zju/nicokara-atlas`。

| 部署目标                         | `SITE_IMAGE` 的标签  |
| -------------------------------- | -------------------- |
| 主分支最近发布的版本             | `main`               |
| 指定版本，例如 Git 标签 `v1.2.0` | `v1.2.0`             |
| 指定一次发布的提交               | `sha-<完整提交 SHA>` |

镜像标签保留 ASCII 字母、数字、`.`、`_` 和 `-`，其余连续字符换成一个 `-`，最多取前 128 个字符。部署时在 ECS 的 `.env` 中填写完整镜像名，例如 `SITE_IMAGE=ghcr.io/karaoke-master-zju/nicokara-atlas:v1.2.0`。

## 首次部署

`WEB_HOST` 默认绑定 `127.0.0.1`，由主机上的 Nginx 转发，改成网卡 IP 后即可通过该 IP 和 `WEB_PORT` 直接访问站点。

1. 将本目录复制到 ECS 的 `/opt/nicokara-atlas/compose/`。在该目录运行以下命令。PostgreSQL 使用 `POSTGRES_DATA_DIR` 指定的主机目录，首次部署请选择空目录。旧服务若占用了 8788，先把下一步的 `WEB_PORT` 改为一个空闲端口，健康检查也用该端口。
2. 创建配置文件。将 `SITE_IMAGE` 改为要部署的 GHCR 镜像标签或摘要，`ALLOWED_ORIGINS` 填站点的 HTTPS 来源。首次从 GHCR 拉取时，私有包需先在 ECS 登录 GHCR。分别运行 `openssl rand -hex 32` 生成 `POSTGRES_PASSWORD` 和 `ATLAS_DB_PASSWORD`。前者用于数据库管理，后者用于站点连接。

   ```sh
   umask 077
   cp .env.example .env
   vi .env
   docker compose pull
   docker compose up -d --wait db web
   curl -fsS http://127.0.0.1:8788/api/health
   ```

3. 从旧站切换时，停用原站点以及下列仍安装的旧任务。新站点接手 8788 前，将 `WEB_PORT` 改回 8788 并运行 `docker compose up -d --wait web`。

   ```sh
   sudo systemctl disable --now nicokara-ecs.service
   for unit in nicokara-scheduler.service nicokara-vocal.service nicokara-bandori.timer nicokara-llfans.timer nicokara-fuji.timer; do
     if systemctl cat "$unit" >/dev/null 2>&1; then sudo systemctl disable --now "$unit"; fi
   done
   ```

   使用旧备份定时器的主机，切换站点时先执行 `sudo systemctl stop nicokara-backup.timer`。已有备份任务结束后，按[容器备份说明](../../docs/ecs-backups.md#docker-compose)切换服务并重新启用定时器。

   安装 [Nginx 示例](nginx.conf)，将 `atlas.example.org` 换成实际域名，再让 Certbot 配置 HTTPS。主机上每个对外服务的域名都照此处理。已有站点直接替换其生效的配置文件。

   ```sh
   sudo install -m 644 nginx.conf /etc/nginx/conf.d/nicokara-atlas.conf
   sudoedit /etc/nginx/conf.d/nicokara-atlas.conf
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx --redirect -d atlas.example.org
   curl -fsS https://atlas.example.org/api/health
   ```

4. 在网页注册账号，用注册时的用户名执行以下命令，再刷新页面即可使用管理功能。

   ```sh
   docker compose exec web node server/dist/main.js role "你的用户名" admin
   ```

   最后一个参数也可以是 `trusted`（受信任账号）或 `user`（普通账号）。角色更改立即生效。之后可在用户管理页把其他账号设为管理员，取消管理员身份仍用上述命令。

## 升级和回滚

升级前记下当前运行的镜像摘要。

```sh
docker image inspect --format '{{index .RepoDigests 0}}' "$(docker compose images -q web)"
```

将 `.env` 的 `SITE_IMAGE` 改为新版本，再执行以下命令。数据仍保存在同一个主机目录。

```sh
docker compose pull web
docker compose up -d --wait web
curl -fsS http://127.0.0.1:8788/api/health
```

回滚时将 `SITE_IMAGE` 设为原镜像摘要（`ghcr.io/karaoke-master-zju/nicokara-atlas@sha256:…`），重跑上述命令。如果新版本已应用旧镜像不认识的数据库迁移，旧服务会拒绝启动。此时部署包含这些迁移的修正版，或按[备份与恢复说明](../../docs/ecs-backups.md)恢复到匹配的数据库版本。

运行 `docker compose ps` 查看服务健康状态，运行 `docker compose logs --tail=100 web db` 查看启动和迁移日志。
