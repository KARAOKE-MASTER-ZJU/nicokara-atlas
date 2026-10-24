# 测试导航

| 目录 | 用途 |
| --- | --- |
| [unit](<unit/>) | 离线单元与回归，含浏览器脚本的模拟环境测试 |
| [browser](<browser/>) | Playwright 交互、点歌、布局、外观等显式检查 |
| [integration](<integration/>) | 本地启动等集成检查 |
| [helpers](<helpers/>) | 测试数据库安全配置、曲库快照读取等辅助工具，不是独立测试集 |
| [fixtures](<fixtures/README.md>) | 固定曲库快照，无真实账户及会话 |

## 默认离线检查

`npm test` 先生成浏览器入口，再由[发现器](<../scripts/run-tests.mjs>) 递归扫描 [scripts](<../scripts/README.md>)、[server](<../server/README.md>)、[worker](<../worker/README.md>) 与本目录中的 `*.check.mjs`。自动发现文件须使用 `node:test`；跳过历史归档及显式人工排除项，不扫描输出目录。运行 `npm run test:list` 核对实际清单。

目录名不等于是否默认运行：服务端、Worker、元数据的领域检查仍与源码相邻，少数历史场景明确排除。默认测试使用固定数据/模拟接口，不需要数据库和生产凭据。

## 显式运行的检查

- `npm run test:browser`、`npm run test:appearance`：浏览器检查；首次运行先按[根说明](<../README.md>) 安装 Chromium。
- `npm run test:local`：[本地启动检查](<integration/local-start.check.mjs>)。
- 收藏合集 SQL 与完整交互：[SQL 检查](<../server/accounts/favorite-collections.pg-check.mjs>)、[浏览器检查](<browser/favorite-collections-order.browser.mjs>)。可设置 `ATLAS_PGLITE_MODULE` 为本机 `@electric-sql/pglite` 的 `dist/index.js` 绝对路径，在内存 PostgreSQL 中验证旧收藏迁移、多合集、排序和点歌顺序；不会连接生产数据库。SQL 检查也支持下述独立本机测试库。
- 真实 PostgreSQL：各领域的 `*.pg-check.mjs`、[跨模块集成检查](<../server/tests/integration.check.mjs>) 和[曲库变更集成检查](<../server/library/library-changes.integration.mjs>)；只接受 `ATLAS_TEST_DATABASE_URL` 指向独立本机测试库，两项集成检查另需唯一 `ATLAS_TEST_SCHEMA=atlas_test_...`。会创建临时表/schema 并写数据，不得使用生产库或生产隧道。
- [人工验证](<../scripts/verify/>)、[诊断](<../scripts/diagnostics/>) 及依赖历史采集输出的检查不属于默认 CI，先阅读目标地址和前置条件。[恢复演练](<../server/restore-check.mjs>) 属于人工运维，不属于测试集。
- [备份恢复回归](<../server/db/backup-restore.check.mjs>) 使用合成数据覆盖上传结果到恢复入口；[真实 PostgreSQL 回归](<../server/db/backup-restore.pg-check.mjs>) 另需两个预先创建的空测试库，配置与清理范围见[备份说明](../docs/ecs-backups.md)。

新增默认检查放入合适分类并使用 `*.check.mjs`；需真实浏览器、数据库、网络或历史输出时明确单独入口与安全条件，必要时更新[发现器](<../scripts/run-tests.mjs>) 的人工排除清单。不要把临时输出当固定测试数据。
