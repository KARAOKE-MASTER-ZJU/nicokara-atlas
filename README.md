# Nicokara Song Atlas

歌曲与 Nicokara 资料库，支持曲库检索、标签筛选、B 站资源搜索、账户收藏和点歌。当前网站由 ECS 和 PostgreSQL 提供服务，Supabase 只存放加密备份。项目为私有仓库，未添加开源许可证，也未完成曲库与素材的公开授权审查。[生产站点](https://nicokara-atlas.com) · [架构导航](docs/architecture.md) · [历史建站方案](docs/history/README-before-github.md)

组织主仓是 [KARAOKE-MASTER-ZJU/nicokara-atlas](https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas)。日常开发在个人私有 fork 进行。项目关系与协作要求见[组织飞书首页](https://jcntv1iqoo5s.feishu.cn/wiki/SG9vw1JOViCrQfkl9tbcNqClnXe)、[内部开发说明](https://jcntv1iqoo5s.feishu.cn/wiki/FozEw4uCki4Q2ik4vcYc1znknAe)和[点歌项目说明](https://jcntv1iqoo5s.feishu.cn/wiki/C8wvw4bGYi5cokkMFJDcAar3nZg)。

## 安装与启动

安装 Git、Node.js 24.19.0 和 pnpm 11.13.1。从仓库根安装整个 workspace，不在各包分别安装，也不另建 npm 锁文件。已有的 `npm start` 和 `npm run ...` 命令可在 pnpm 安装后继续使用。[pnpm 安装说明](https://pnpm.io/installation)

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm run dev
```

打开 <http://127.0.0.1:8787>。开发命令启动 Vite，支持热更新，不需要预先编译服务端。`pnpm start` 构建并启动本机服务。`pnpm run start:server` 直接启动已有构建。Windows 也可双击 `start-local.bat`，日志在 `outputs/local-server/`。

布局或锁文件更新后，首次启动会提示并执行一次 `pnpm install --frozen-lockfile`。已同步时跳过，失败时退出并保留当前锁文件。原有根目录 `.env` 配置不用迁移。

默认模式读取仓库曲库，将草稿保存在当前浏览器。无需生产凭据。B 站搜索可能访问公开上游，账户、云端收藏和后台任务需另接后端。

## 本机后端与配置

| 文件 | 用途 |
| --- | --- |
| `.env.local.example` → `.env.local` | 可选本地代理。开发与本机服务都从根目录读取 |
| `.env.server.example` → `.env.server.local` | 可选本机 API 与 PostgreSQL 连接 |
| `.env.test.example` → `.env.test.local` | 独立 PostgreSQL 检查 |
| `ops/ecs/deploy.example.ps1` → `config/deploy.local.ps1` | 可选 Workbench 路径和 ECS 实例覆盖 |

需要完整功能时，在本机 PostgreSQL 17 创建专用角色和它拥有的 `atlas_dev` 数据库，应用 [schema.sql](apps/server/resources/schema.sql)。复制示例配置，将 `.env.server.local` 的 `DATABASE_URL` 指向该库，再运行：

```bash
pnpm run dev:backend
```

在 `.env.local` 设置 `NICOKARA_API_UPSTREAM=http://127.0.0.1:8788`，重启前端。开发后端只接受回环的 `atlas_dev` 或 `atlas_dev_*` 数据库。准备测试数据时使用合成账户与曲库，不导入生产备份。

浏览器从同源 `/src/runtime-config.json` 读取公开配置。静态构建默认 `isolated`，显式本机代理和 ECS 包使用 `ecs`，API 走同源 `/api`。配置可独立替换，不改变 `/assets/` 哈希。生产环境文件在 ECS 的 `/etc/nicokara-atlas/app.env`，不进 Git。只有明确要连线上时才同时设置远程 `NICOKARA_API_UPSTREAM` 和 `NICOKARA_ALLOW_REMOTE_API=true`，自动化检查不使用远程代理。

## 构建与检查

`pnpm run build` 将 Vue 构建到根 `dist/`，将服务端 TypeScript 编译到 `apps/server/dist/`。只构建网页用 `pnpm --filter=@atlas/web run build`。根目录的 `pnpm run server:backup` 等维护命令会先编译服务端。直接执行编译产物或独立数据库检查前，先运行 `pnpm run build:server`。

```bash
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
pnpm run test:local
pnpm run check:repository
git diff --check
```

离线测试无需账号、后端或数据库，`pnpm run test:list` 显示实际清单。浏览器和 PostgreSQL 检查另见[测试入口](tests/README.md)。`check:repository` 默认检查工作区与暂存区。提交后、推送前可用 `pnpm run check:push` 检查 `origin/main..HEAD`，或用 `pnpm run check:repository --range <base>..<head>` 指定基准。

CI 在 Linux 和 Windows 用同一把 pnpm 锁构建，Chromium 契约在 Linux 跑。直接 push 触发范围由 [Checks 工作流](.github/workflows/checks.yml) 定义，当前为 `main` 和 `codex/**`，主仓任务分支的 push 运行会按条件跳过完整检查。其他分支可用目标为 `main` 的 PR 或由有权限的维护者在 **Actions → Checks → Run workflow** 指定 ref 检查。工作流不部署。纯 `README.md` 或 `docs/` Markdown 改动按条件只走快速检查。

## 本机打包与发布

仅在本机打包时，构建后选择一个还不存在的 `outputs/` 子目录：

```bash
pnpm run build
node scripts/build/package-ecs.mjs outputs/ecs-check
tar -czf outputs/ecs-check.tar.gz -C outputs/ecs-check .
```

Windows PowerShell 也可用 `pnpm run deploy:check` 完成构建与打包。以上命令不会上传。ECS 包包含网页、编译后的服务端、`@atlas/server` 的生产依赖和[运行时清单](ops/ecs/release-files.json)列出的运维文件。解包后由 Node 直接启动，不需要仓库、pnpm store、TS 编译器或 loader。共享库由 workspace 生产包携带，不另抄一份。

获准发布时，在具备 Workbench CLI 和 ECS 权限的 Windows PowerShell 执行 `pnpm run deploy`。脚本上传 release，切换 `current`，检查健康并在失败时恢复旧代码。生产配置和数据库留在原位。日常发布不使用账户重置参数。发布前后检查、备份与回滚见 [ECS 运维](apps/server/README.md)；Cloudflare 原始配置 dry-run 见 [Worker](apps/worker/README.md)。

## 跨电脑协作

每台电脑独立克隆私有 fork、安装依赖并配置凭据。将个人 fork 设为 `origin`，组织主仓设为 `upstream`。例如：

```bash
git clone https://github.com/NSH1RO/nicokara-atlas.git
cd nicokara-atlas
git remote add upstream https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas.git
git remote -v
git config --local remote.pushDefault origin
git fetch upstream
git switch --no-track -c refactor/my-task upstream/main
```

其他贡献者将示例中的个人 fork 换成自己的地址。任务分支按工作命名。需要跨电脑接续时，在获准推送后，用 `git fetch origin` 和 `git switch --track origin/<任务分支>` 获取。已有同名分支时先核对差异，再快进同步。需要主仓 PR 检查而组织禁用了 fork Actions 时，由有权限的维护者按内部流程发起主仓内 PR。Git 不同步本地配置、浏览器数据、数据库、备份或凭据。

从[架构导航](docs/architecture.md)定位模块。专项说明见[元数据采集](scripts/metadata/README.md)、[点歌](apps/server/KTV.md)与[人声检测](scripts/vocal-detect/README.md)。
