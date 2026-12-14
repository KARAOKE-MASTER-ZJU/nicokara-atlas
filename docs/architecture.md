# 目录与开发入口

在仓库根运行 `pnpm install --frozen-lockfile`。各应用和共享包声明自己的依赖，根 `pnpm-lock.yaml` 锁定整个工作区。[启动、检查和打包命令](../DEVELOP.md)

```text
apps/
  web/        Vue、Vite 和静态资源
  server/     Fastify、PostgreSQL；订阅、失效检查的后台循环
  importer/   企划导入工作程序（Node）
  vocal-worker/ 人声检测工作程序（Python + ONNX）
packages/
  shared/     跨端规则与 Node 请求包体工具，编译后分出口
  bilibili/   ECS 服务端和本地代理共用的 B 站访问模块
ops/
  package/    发布包构建脚本、数据库 Compose、systemd 服务与 Nginx 示例
  workers/    企划导入与人声检测发布包构建脚本与 systemd 服务
scripts/      本机启动、构建与检查工具
tests/        跨应用契约、夹具与共用工具
docs/         开发与运维
```

| 要改什么                       | 去哪里                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面、组件与业务交互           | [前端](../apps/web/src/)                                                                                                                           |
| 浏览器 API 与本机偏好存储      | [前端 services](../apps/web/src/services/)                                                                                                         |
| 本地预览示例曲库（合成数据）   | [sample-library.json](../apps/web/data/sample-library.json)                                                                                        |
| Fastify 路由、业务与数据访问   | [HTTP 路由](../apps/server/src/http/routes/)、[业务模块](../apps/server/src/modules/)、[基础设施](../apps/server/src/infra/)                       |
| 备份与 PostgreSQL 表结构       | [备份与恢复](../apps/server/src/operations/backup/)、[SQL 迁移目录](../apps/server/resources/migrations/)                                          |
| B 站搜索、来源、视频与访问策略 | [B 站包](../packages/bilibili/src/)                                                                                                                |
| 通用业务规则和 Node 请求体处理 | [共享包](../packages/shared/README.md)                                                                                                             |
| 云端入口、部署与运维           | [ECS](../apps/server/README.md)、[备份说明](ecs-backups.md)                                                                                        |
| 企划导入与人声检测（工作程序） | [importer](../apps/importer/)、[importer.md](importer.md)、[vocal-worker](../apps/vocal-worker/README.md)、[ops/workers](../ops/workers/README.md) |

## 构建和发布

`pnpm run dev` 不编译服务端。整站构建把网页输出到根 `dist/`，服务端输出到 `apps/server/dist/`。构建产物使用同源 `/api`。联调本机后端时，先在根目录的 `.env.local` 设置 `NICOKARA_API_UPSTREAM`，再运行 `pnpm dev` 或 `pnpm start`。

新增发布包运行所需的文件时，核对 [站点包构建脚本](../ops/package/build.sh) 或 [工作程序构建脚本](../ops/workers/build.sh) 中的复制步骤。站点部署和回滚按 [发布包部署说明](../ops/package/README.md) 操作，企划导入和人声检测按 [工作程序部署说明](../ops/workers/README.md) 操作。

验证入口见[测试说明](../tests/README.md)。临时回放、截图和日志留在验收目录。
