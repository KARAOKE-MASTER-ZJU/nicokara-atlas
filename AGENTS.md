# 项目协作约定

- 站点发布包（主要方式，附在 GitHub Releases）和容器镜像（`ghcr.io/karaoke-master-zju/nicokara-atlas`）均由 GitHub Actions 构建。部署与回滚由维护者手动执行，步骤见 [发布包部署说明](ops/package/README.md) 和 [Docker Compose 部署说明](ops/docker/README.md)。
- 更换版本后，核对 `/api/health` 和本次发布涉及的功能。
- 常规发布沿用已有账号和数据库。重置账号或数据库需要单独授权。
- 主仓库（`https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas`）为公开仓库，代码、提交说明、PR、评论和文档中均不写入凭据、个人信息、服务器地址和私有域名。
- 任务完成、相关检查通过后，改动提交在本地任务分支；推送、开 PR、合并及打标签均需用户在当次任务中明确确认后再执行。若用户在具体任务中有另行要求，以当次要求为准。
- 推送至 `https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas` 前，须检查差异并运行仓库安全检查（`pnpm run check:repository`）；只提交项目源码、测试及必要说明，不提交凭据、构建产物或本地测试输出，不使用强制推送。
- 后续开发以主仓库的 `main` 分支为源码基准：开工前核对并同步远程状态，在本地任务分支上开发，通过 PR 合入。删除或替换本地工作区前，先保存未纳入 Git 的必要工具、配置及输出，并验证新克隆能正常开发和构建镜像。
