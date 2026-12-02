# 脚本导航

日常继续使用[根 README](<../README.md>) 的 pnpm 命令；顶层启动、构建、测试和部署入口保留原路径，分类目录承载内部实现或专项工具。

| 目录 | 用途 |
| --- | --- |
| [build](<build/>) | ECS 打包与生产依赖部署树 |
| [dev](<dev/>) | 本地配置、API 代理和 npm 启动兼容工具 |
| [diagnostics](<diagnostics/>) | 诊断、性能实验和上游探测 |
| [maintenance](<maintenance/>) | 曲库审计、导出和人工维护；先核对输入与写入范围 |
| [metadata](<metadata/README.md>) | 元数据操作指南、测试和历史工具。现役采集与更新命令见[服务端元数据目录](../apps/server/src/metadata/) |
| [vocal-detect](<vocal-detect/README.md>) | 人声检测依赖与实验工具 |
| [legacy](<legacy/README.md>) | 一次性历史迁移与修复，不作为当前开发入口 |

- [build.mjs](build.mjs) 编译 `apps/server/dist/`，并从 `apps/web/` 构建根 `dist/`。ECS 发布文件见[运行时清单](../ops/ecs/release-files.json)。
- 离线检查放在领域或 [tests/unit](../tests/unit/) 中。浏览器和启动检查见[测试导航](../tests/README.md)。
- 运行验证、诊断和维护前先读脚本的目标地址、输入、模拟范围及写入开关；所在分类不保证只读或离线，不使用生产凭据运行自动化测试。
- 新增工具按职责归类，若属于运行时依赖须更新发布清单；不要无故改动已有启动与运维命令。详见[新增模块步骤](<../docs/architecture.md#新增模块步骤>)。

直接运行带服务端导入的维护命令前，先执行 `pnpm run build:server`。恢复资源检查误覆盖的人声标注使用 [recover-vocal-labels.mjs](<maintenance/recover-vocal-labels.mjs>)：先提供事故前曲库的私有 JSON（`observedAt`、`sourceBackup`、`videos`，资源保留 URL、标题、sourceTitle/sourcePartTitle、CID 和标签），执行 `node scripts/maintenance/recover-vocal-labels.mjs --reference REFERENCE --plan NEW_PLAN` 生成清单。核对后以相同参数加 `--apply --backup-directory PRIVATE_DIR` 写入。脚本保留备份之后的人工/音频检测决定，跳过已删除、不可用、URL/CID 或真实标题变化的资源；清单变化即中止。写入前备份锁定的当前曲库，仅恢复 vocal 标签，并在同一数据库事务保存历史与审计。备份、清单和恢复输出不得纳入 Git。

2026-10-23 已修复空分 P 标题首次补齐时误清除 vocal 的问题，真实主标题/分 P 标题变化仍重新判断。使用北京时间 10 月 22 日 02:31 的加密备份，结合之后的操作日志恢复 3,092 条标注（On 2,675、Off 249、待确认 168）；跳过 7 条真实标题变化、3 条 CID 变化、2 条不可用及 2 条已删除资源。已逐字段核对仅 vocal 标签变化，恢复清单归零；3,092 条旧数据重放与 636 项离线测试通过，线上健康和发布资产校验通过。恢复前曲库与完整清单保存在 ECS 私有恢复目录，未纳入仓库。
