# 测试入口

| 命令                                          | 验证范围                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                                   | 先编译服务端，再运行离线领域、API、Worker 和发布清单检查。无需数据库或常驻进程                                    |
| `pnpm run test:list`                          | 列出离线检查实际发现的文件                                                                                        |
| `pnpm run test:browser`                       | Chromium 检查曲库与公共弹窗。先运行 `pnpm --filter=@atlas/web exec playwright install chromium`，不需要预编译后端 |
| `pnpm run build` 后运行 `pnpm run test:local` | 默认隔离启动、显式回环代理、ECS 包公开配置与哈希资产                                                              |
| `node --env-file=.env.test.local <脚本>`      | PostgreSQL 领域与集成检查                                                                                         |

直接运行 Node 的 PostgreSQL 检查前执行 `pnpm run build:server`。检查只读取 `ATLAS_TEST_DATABASE_URL`，使用回环的 `atlas_test` 或 `atlas_test_*` 数据库。[跨模块集成](../apps/server/test/integration.check.mjs)还要求唯一的 `ATLAS_TEST_SCHEMA=atlas_test_...`。[加密备份和恢复检查](../docs/ecs-backups.md)另需一个空的恢复目标库。

新增离线契约用 `node:test`，文件名以 `.check.mjs` 结尾。服务端和共享包的测试导入编译产物。API 契约可用 Fastify `app.inject()` 验证状态与响应，涉及压缩、超限或断开连接时用真实本机连接。夹具使用合成数据或公开数据，临时回放、截图和日志留在仓库外。

离线检查里需要真实 SQL 行为的（曲库读写、乐观锁、撤回、收藏偏好），用 [`helpers/database.mjs`](helpers/database.mjs) 打开内存 PostgreSQL（PGlite），执行的是线上同一份 `schema.sql`，随 `pnpm test` 一起运行，不需要本机数据库。

## 测试原则

- **测行为，不测实现。** 断言的是输入对应的输出、接口的状态码与响应、写入后能读到的数据，以及对外部系统可观察的效果（向 B 站或点歌平台发了什么请求、恢复到了哪个库）。重构没有改变行为时，测试不应该失败。
- **不断言实现细节。** 内部函数的调用次数、数据库查询次数、调用顺序、具体 SQL 文本、事务语句都属于实现，不写进断言。
- **次数本身是设计要求时可以断言，但要写明要求。** 例如：缓存有效期内不再请求 B 站（限速要求）、校验失败时不产生任何写入、重试不超过上限、同一请求不重复点歌。测试名或注释要说明防的是哪条要求。
- **测试要防真实会出的问题，不复述实现。** 只把函数里的比较或常量原样再写一遍的测试（如阈值 `a`，断言 `f(a+1)` 为真）不写；阈值、关键词这类会调的参数从源码取，调参不用改测试。
- **表结构只取自 `apps/server/resources/schema.sql`。** 需要建部分表的数据库检查用 [`helpers/schema.mjs`](helpers/schema.mjs) 的 `temporarySchema()`，不在测试里手写建表语句。
