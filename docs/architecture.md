# 目录与开发入口

在仓库根运行 `pnpm install --frozen-lockfile`。各应用和共享包声明自己的依赖，根 `pnpm-lock.yaml` 锁定整个工作区。[启动、检查和打包命令](../DEVELOP.md)

```text
apps/
  web/        Vue、Vite 和静态资源
  server/     Fastify、PostgreSQL、调度和 Vocal
  worker/     Cloudflare 入口和旧站跳转
packages/
  shared/     跨端规则与 Node 请求包体工具，编译后分出口
  bilibili/   Node 和 Worker 共用的 B 站能力
ops/
  ecs/        发布映射、Nginx 和 systemd
  supabase/   历史建库、冻结与回退 SQL
scripts/      本机启动、构建、部署及专项工具
tests/        跨应用契约、夹具与共用工具
docs/         开发、运维与历史记录
```

| 要改什么                          | 去哪里                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面、组件与业务交互              | [前端](../apps/web/src/)                                                                                                                                                  |
| 浏览器 API、IndexedDB、同步与轮询 | [前端 services](../apps/web/src/services/)                                                                                                                                |
| 内置离线曲库                      | [imported-data.json](../apps/web/data/imported-data.json)                                                                                                                 |
| Fastify 路由、业务与数据访问      | [HTTP 路由](../apps/server/src/http/routes/)、[业务模块](../apps/server/src/modules/)、[基础设施](../apps/server/src/infra/)                                              |
| 定时调度与 Vocal 进程             | [进程入口](../apps/server/src/workers/)、[ECS 包内路径](../apps/server/README.md)                                                                                         |
| 元数据采集、审核与入库            | [采集命令](../apps/server/src/modules/metadata/)、[请求与快照](../apps/server/src/modules/metadata/collection/)、[入库规则](../apps/server/src/modules/metadata/storage/) |
| 维护命令、备份与 PostgreSQL SQL   | [维护命令](../apps/server/src/cli/)、[备份与恢复](../apps/server/src/operations/backup/)、[SQL 资源](../apps/server/resources/)                                           |
| B 站搜索、来源、视频与访问策略    | [B 站包](../packages/bilibili/src/)                                                                                                                                       |
| 通用业务规则和 Node 请求体处理    | [共享包](../packages/shared/README.md)                                                                                                                                    |
| 云端入口、部署与运维              | [Worker](../apps/worker/README.md)、[ECS](../apps/server/README.md)、[备份说明](ecs-backups.md)                                                                           |

## 构建和发布

`pnpm run dev` 不编译服务端。整站构建把网页输出到根 `dist/`，服务端输出到 `apps/server/dist/`。本机配置仍从仓库根读取。公开 `/src/runtime-config.json` 是浏览器 URL，可在 ECS 独立替换。

ECS 打包按[发布文件映射](../ops/ecs/release-files.json)整理产物。发布包里的 `server/` 和 `scripts/metadata/` 仍提供现有 unit 和运维命令需要的路径。新增运行时资源或子进程时，先在源目录放到所属模块，再核对映射及解包启动。浏览器、Worker 和服务端各自使用所声明的 workspace 包。本机的构建、启动与诊断工具用 Node 24.19.0 直接运行 TypeScript。随 ECS 发布的命令放在 `apps/server/src/`，由打包器将稳定的包内入口映射到编译产物。

验证入口见[测试说明](../tests/README.md)。临时回放、截图和日志留在验收目录。
