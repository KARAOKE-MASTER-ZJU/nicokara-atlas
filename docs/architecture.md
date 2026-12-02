# 目录与开发入口

网页从 [apps/web/index.html](../apps/web/index.html) 进入 [前端主模块](../apps/web/src/frontend/main.ts)。`pnpm run dev`、`pnpm start` 和 ECS 使用同一套 Vue 代码。启动与本机后端配置见[根 README](../README.md)。

依赖由各 workspace 包声明。前端依赖在 `apps/web/package.json`，项目级工具仍在根 `package.json`，ECS 生产依赖在 `server/package.json`，Wrangler 在 `worker/package.json`，共享规则在 `shared/`。在仓库根运行 `pnpm install --frozen-lockfile`。

| 要改什么 | 去哪里 |
| --- | --- |
| 页面装配、顶栏与跨页导航 | [apps/web/src/frontend/views](../apps/web/src/frontend/views/)、[App.vue](../apps/web/src/frontend/App.vue) |
| 筛选栏、抽屉、弹窗和通用控件 | [apps/web/src/frontend/components/ui](../apps/web/src/frontend/components/ui/) |
| 曲库、收藏、账户、编辑、点歌和任务分区 | [apps/web/src/frontend/features](../apps/web/src/frontend/features/) |
| 选择、匹配、备份和并发合并等规则 | [apps/web/src/frontend/domain](../apps/web/src/frontend/domain/)、[shared/rules](../shared/rules/) |
| HTTP、IndexedDB、云端同步和轮询 | [apps/web/src/frontend/services](../apps/web/src/frontend/services/) |
| 通用间距、配色和控件样式 | [apps/web/src/frontend/styles](../apps/web/src/frontend/styles/) |
| 原生 HTTP 与核心域路由 | [server/src/http](../server/src/http/) |
| 账户、收藏和曲库规则与数据访问 | [server/src/domains](../server/src/domains/) |
| 其他后台任务与运维入口 | [server](../server/README.md) |
| B 站搜索、来源、视频与访问策略 | [packages/bilibili](../packages/bilibili/src/) |
| Cloudflare 绑定与旧站跳转 | [worker](../worker/README.md) |
| 构建、本地代理与打包 | [scripts](../scripts/README.md)、[config/runtime-files.json](../config/runtime-files.json) |

## 新增模块步骤

1. 页面只负责装配。业务组件和浏览器交互放在对应的 feature。有多个调用方的纯规则放进 domain，服务端也用的规则直接从 shared 导入。
2. API 调用和存储放进 services。曲库读已保存快照，编辑草稿单独持有，UI 状态按业务分开。同步和任务轮询不穿过彼此的状态边界。
3. 先看通用组件和 Token。局部样式放进对应组件的 CSS 层，换皮肤时改 Token，避免用跨组件覆盖补布局。
4. 新增服务端或 Worker 的运行时引用时更新发布清单。除了静态导入，还要检查动态读文件、子进程入口和运行时数据。前端静态素材放入 `public/` 或交给 Vite 打包。
5. 把需要长期保护的用例放入对应的[测试分类](../tests/README.md)。一次性浏览器脚本、日志和截图留在验收环境，不纳入仓库。
