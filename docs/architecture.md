# 目录与开发入口

在仓库根运行 `pnpm install --frozen-lockfile`。依赖声明留在所属 workspace 包，根 `pnpm-lock.yaml` 锁定整个工作区。启动、检查和打包命令见[根 README](../README.md)。

```text
apps/web/                Vue、Vite、网页入口与静态资源
  src/frontend/         页面、组件、业务、存储
server/
  src/http/              Fastify 路由、hooks、会话与响应
  src/domains/           领域服务与 Repository
  src/db/                PostgreSQL 连接和事务
  src/workers/           调度与 Vocal 进程
  *.mjs                  稳定的启动与运维入口
packages/bilibili/       Node 和 Worker 共用的 B 站能力
worker/                  Cloudflare 入口、绑定和旧站跳转
shared/
  rules/                 跨运行时业务规则
  node/                  只供 Node 使用的包体工具
scripts/                 构建、本机代理、发布和专项命令
config/                  ECS 运行时文件清单与发布配置示例
tests/                   离线、启动与浏览器检查导航
src/imported-data.json   仍在根 src 的离线曲库
```

前端从 [apps/web/index.html](../apps/web/index.html) 进入 [main.ts](../apps/web/src/frontend/main.ts)。`pnpm run dev` 只启动网页和本机路由，不会编译 `server/dist/`。整站构建输出根 `dist/` 和 `server/dist/`，两者均为生成目录。

| 要改什么 | 去哪里 |
| --- | --- |
| 页面装配与导航 | [views](../apps/web/src/frontend/views/)、[App.vue](../apps/web/src/frontend/App.vue) |
| 筛选、抽屉、弹窗及通用控件 | [components/ui](../apps/web/src/frontend/components/ui/) |
| 曲库、账户、收藏、编辑、点歌与任务 | [features](../apps/web/src/frontend/features/) |
| 纯业务规则与已保存的数据模型 | [domain](../apps/web/src/frontend/domain/)、[shared/rules](../shared/rules/) |
| API、IndexedDB、同步及轮询 | [services](../apps/web/src/frontend/services/) |
| 配色、间距和通用控件样式 | [styles](../apps/web/src/frontend/styles/) |
| 服务端 HTTP、业务与数据访问 | [routes](../server/src/http/routes/)、[domains](../server/src/domains/) |
| 进程启动、ECS 与备份 | [server](../server/README.md)、[备份说明](ecs-backups.md) |
| B 站搜索、来源、视频与访问策略 | [packages/bilibili](../packages/bilibili/src/) |
| Cloudflare 与旧站跳转 | [worker](../worker/README.md) |

## 新增模块步骤

1. 界面优先复用现有控件和主题 Token。页面做装配，交互放对应 feature，API 与存储走 services。浏览器与后端都用的纯规则从 `@atlas/shared/rules/*` 导入。
2. 服务端按领域注册 Fastify 路由。路由处理 HTTP 入出参，业务放领域服务，SQL 放 Repository。同一事务传同一个 PostgreSQL client。
3. 新增命令、动态读文件或子进程资源时核对 [config/runtime-files.json](../config/runtime-files.json)。`server/dist/` 与 workspace 生产依赖由打包器收集，无须逐个列入清单。网页图标进 [apps/web/public/icons](../apps/web/public/icons/)，其他资产交给 Vite。
4. 用[测试入口](../tests/README.md)定位长期契约检查。一次性回放、截图和日志留在验收目录。
