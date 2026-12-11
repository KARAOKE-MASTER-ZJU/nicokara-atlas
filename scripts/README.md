# 脚本导航

在仓库根目录运行[开发命令](../DEVELOP.md)。直接执行 TypeScript 工具时使用 Node.js 24.19.0。

- 本地配置、API 代理和 workspace 依赖检查在 [dev/](dev/)。
- [build.ts](build.ts) 将服务端编译到 `apps/server/dist/`，并将网页构建到仓库根目录的 `dist/`。构建和部署站点镜像见 [Compose 部署步骤](../ops/docker/README.md)。
- 离线检查放在领域或 [tests/unit](../tests/unit/) 中。浏览器和启动检查见[测试导航](../tests/README.md)。
- 运行验证、诊断和维护前先读脚本的目标地址、输入、模拟范围及写入开关；所在分类不保证只读或离线，不使用生产凭据运行自动化测试。
- 新增工具按职责归类。站点镜像需要的运行时文件见[构建和发布](../docs/architecture.md#构建和发布)。
