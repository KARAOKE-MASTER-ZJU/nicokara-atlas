# 测试入口

| 命令                                          | 验证范围                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                                   | 先编译服务端，再运行离线领域、API、Worker 和发布清单检查。无需数据库或常驻进程                                    |
| `pnpm run test:list`                          | 列出离线检查实际发现的文件                                                                                        |
| `pnpm run test:browser`                       | Chromium 检查曲库与公共弹窗。先运行 `pnpm --filter=@atlas/web exec playwright install chromium`，不需要预编译后端 |
| `pnpm run build` 后运行 `pnpm run test:local` | 默认隔离启动、显式回环代理、ECS 包公开配置与哈希资产                                                              |
| `node --env-file=.env.test.local <脚本>`      | PostgreSQL 领域与集成检查                                                                                         |

直接运行 Node 的 PostgreSQL 检查前执行 `pnpm run build:server`。检查只读取 `ATLAS_TEST_DATABASE_URL`，使用回环的 `atlas_test` 或 `atlas_test_*` 数据库。[跨模块集成](../apps/server/test/integration.check.mjs)和[曲库变更集成](../apps/server/test/library/library-changes.integration.mjs)还要求唯一的 `ATLAS_TEST_SCHEMA=atlas_test_...`。[加密备份和恢复检查](../docs/ecs-backups.md)另需一个空的恢复目标库。

新增离线契约用 `node:test`，文件名以 `.check.mjs` 结尾。服务端和共享包的测试导入编译产物。API 契约可用 Fastify `app.inject()` 验证状态与响应，涉及压缩、超限或断开连接时用真实本机连接。夹具使用[合成快照](fixtures/README.md)或公开数据，临时回放、截图和日志留在仓库外。
