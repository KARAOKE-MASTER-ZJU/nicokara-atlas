# 目录与开发入口

在仓库根运行 `pnpm install --frozen-lockfile`。各应用和共享包声明自己的依赖，根 `pnpm-lock.yaml` 锁定整个工作区。[启动、检查和打包命令](../DEVELOP.md)

```text
apps/
  web/        Vue、Vite 和静态资源
  server/     Fastify、PostgreSQL；订阅、失效检查的后台循环
  importer/   企划导入工作程序（Node）
  vocal-worker/ 人声检测工作程序（Python + ONNX）
  worker/     Cloudflare 入口和旧站跳转
packages/
  shared/     跨端规则与 Node 请求包体工具，编译后分出口
  bilibili/   Node 和 Worker 共用的 B 站能力
ops/
  ecs/        发布映射、Nginx
  workers/    工作程序的 systemd 服务
  supabase/   历史建库、冻结与回退 SQL
scripts/      本机启动、构建、部署及专项工具
tests/        跨应用契约、夹具与共用工具
docs/         开发、运维与历史记录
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
| 云端入口、部署与运维           | [Worker](../apps/worker/README.md)、[ECS](../apps/server/README.md)、[备份说明](ecs-backups.md)                                                    |
| 企划导入与人声检测（工作程序） | [importer](../apps/importer/)、[importer.md](importer.md)、[vocal-worker](../apps/vocal-worker/README.md)、[ops/workers](../ops/workers/README.md) |

## 构建和发布

`pnpm run dev` 不编译服务端。整站构建把网页输出到根 `dist/`，服务端输出到 `apps/server/dist/`。本机配置仍从仓库根读取。公开 `/src/runtime-config.json` 是浏览器 URL，可在 ECS 独立替换。

ECS 打包按[发布文件映射](../ops/ecs/release-files.json)整理产物。发布包里的 `server/` 提供现有 unit 和运维命令需要的路径。新增运行时资源或子进程时，先在源目录放到所属模块，再核对映射及解包启动。浏览器、Worker 和服务端各自使用所声明的 workspace 包。本机的构建、启动与诊断工具用 Node 24.19.0 直接运行 TypeScript。随 ECS 发布的命令放在 `apps/server/src/`，由打包器将稳定的包内入口映射到编译产物。

验证入口见[测试说明](../tests/README.md)。临时回放、截图和日志留在验收目录。
