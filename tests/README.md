# 测试入口

| 命令 | 验证范围 |
| --- | --- |
| `pnpm test` | 离线领域与协议检查，包括前端、API、Worker 和发布清单。无需服务或数据库。 |
| `pnpm run test:list` | 查看默认离线检查实际发现的文件。 |
| `pnpm run test:browser` | Chromium 中验证根入口的曲库筛选与抽屉，以及公共弹窗的关闭和草稿保护。先运行 `pnpm --filter=@atlas/web exec playwright install chromium`。 |
| `pnpm run build` 后运行 `pnpm run test:local` | 默认隔离启动、显式本地代理、生产包公开配置与哈希资产。只用回环服务。 |
| `node --env-file=.env.test.local <脚本>` | 运行 `*.pg-check.mjs` 或独立数据库集成检查。 |

`pnpm test` 会先编译服务端。直接运行表中的 Node 命令前执行 `pnpm run build:server`。PostgreSQL 检查只读取 `ATLAS_TEST_DATABASE_URL`，要求独立回环 `atlas_test` 库。[跨模块集成](../server/tests/integration.check.mjs)和[曲库变更集成](../server/library/library-changes.integration.mjs)还要求唯一的 `ATLAS_TEST_SCHEMA=atlas_test_...`。备份恢复演练另见[备份说明](../docs/ecs-backups.md)。

新增离线测试使用 `*.check.mjs` 与 `node:test`，放在领域目录旁或 [unit](unit/) 中。临时验证、截图和日志保存在仓库外。固定数据只使用[合成快照](fixtures/README.md)或公开数据，不带真实账户和会话。
