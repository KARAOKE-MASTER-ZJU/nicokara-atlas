# 脚本导航

启动、构建、测试和打包请从仓库根运行[开发命令](../DEVELOP.md)。直接执行下表中的 TypeScript 工具时使用 Node.js 24.19.0。

| 目录            | 用途                                    |
| --------------- | --------------------------------------- |
| [build](build/) | ECS 打包与生产依赖部署树                |
| [dev](dev/)     | 本地配置、API 代理和 workspace 依赖检查 |

- [build.ts](build.ts) 编译 `apps/server/dist/`，并从 `apps/web/` 构建根 `dist/`。ECS 发布文件见[运行时清单](../ops/ecs/release-files.json)。
- 离线检查放在领域或 [tests/unit](../tests/unit/) 中。浏览器和启动检查见[测试导航](../tests/README.md)。
- 运行验证、诊断和维护前先读脚本的目标地址、输入、模拟范围及写入开关；所在分类不保证只读或离线，不使用生产凭据运行自动化测试。
- 新增工具按职责归类，若属于运行时依赖须更新发布清单；不要无故改动已有启动与运维命令。见[构建和发布](../docs/architecture.md#构建和发布)。
